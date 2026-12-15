use super::*;
use git::TempRepo;
use std::fs;

async fn git(dir: &Path, args: &[&str]) -> String {
    let out = git::command(dir, true)
        .args(args)
        .stderr(Stdio::piped())
        .output()
        .await
        .unwrap();
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap()
}

fn token() -> Result<Option<String>, String> {
    Ok(Some("fixture".into()))
}

fn fixture<'a>(project: &'a Path, bare: &Path) -> Target<'a> {
    let mut target = Target::new(project, "org", "demo");
    target.push_url = bare.to_str().unwrap().into();
    target.responses = Some(Default::default());
    target
}

impl Target<'_> {
    fn reply(&self, path: &str, code: u16, body: &str) {
        let request = if path.starts_with("POST ") || path.starts_with("GET ") {
            path.into()
        } else {
            format!("GET {}{path}", self.api)
        };
        self.responses.as_ref().unwrap().lock().unwrap().push_back((
            request,
            HttpResponse {
                code,
                headers: vec![],
                body: body.into(),
            },
        ));
    }

    fn missing(&self) {
        self.reply("", 200, r#"{"default_branch":"release/v1","size":0}"#);
        self.reply("/branches/release%2Fv1", 404, "{}");
    }

    fn empty_refs(&self) {
        self.reply("/branches?per_page=1", 200, "[]");
        self.reply("/tags?per_page=1", 200, "[]");
        self.reply(
            "/commits?per_page=1",
            409,
            r#"{"message":"Git Repository is empty."}"#,
        );
    }

    async fn prepare(&self) -> EnsureResult {
        let result = self.ensure(true, token, |_, _| {}).await.unwrap();
        assert!(self.responses.as_ref().unwrap().lock().unwrap().is_empty());
        result
    }

    async fn prepare_blank(&self) -> EnsureResult {
        let result = self.create_blank_repo(true, token).await.unwrap();
        assert!(self.responses.as_ref().unwrap().lock().unwrap().is_empty());
        result
    }
}

#[tokio::test]
async fn only_empty_root_reaches_bare_and_project_is_unchanged() {
    let project = TempRepo::create().unwrap();
    let bare = TempRepo::create().unwrap();
    let dir = &project.0;
    git(&bare.0, &["init", "--bare", "--template="]).await;
    assert!(git::init(dir, "private").await);
    fs::write(dir.join("tracked"), "private history").unwrap();
    git(dir, &["add", "tracked"]).await;
    git(
        dir,
        &[
            "-c",
            "user.name=Local",
            "-c",
            "user.email=local@example.org",
            "commit",
            "-m",
            "private",
        ],
    )
    .await;
    fs::write(dir.join("tracked"), "staged").unwrap();
    git(dir, &["add", "tracked"]).await;
    fs::write(dir.join("tracked"), "unstaged").unwrap();
    fs::write(dir.join("untracked"), "local").unwrap();
    git(dir, &["config", "commit.gpgSign", "true"]).await;
    let head = git(dir, &["rev-parse", "HEAD"]).await;
    let index = fs::read(dir.join(".git/index")).unwrap();
    let target = fixture(dir, &bare.0);
    target.missing();
    target.empty_refs();
    let check = target.check(token).await;
    assert_eq!(check.empty, Some(true));
    assert!(!check.ready);
    target.missing();
    target.empty_refs();
    let result = target.prepare().await;
    assert_eq!(result.status, "ok");
    assert!(result.initial_commit_pushed && result.origin_added && !result.git_initialized);
    assert_eq!(git(dir, &["rev-parse", "HEAD"]).await, head);
    assert_eq!(
        git(dir, &["symbolic-ref", "HEAD"]).await.trim(),
        "refs/heads/private"
    );
    assert_eq!(fs::read(dir.join(".git/index")).unwrap(), index);
    assert_eq!(git(dir, &["show", ":tracked"]).await.trim(), "staged");
    assert_eq!(fs::read_to_string(dir.join("tracked")).unwrap(), "unstaged");
    assert_eq!(fs::read_to_string(dir.join("untracked")).unwrap(), "local");
    assert!(!fs::read_to_string(dir.join(".git/config"))
        .unwrap()
        .contains("fixture"));
    assert_eq!(
        git(&bare.0, &["for-each-ref", "--format=%(refname)"])
            .await
            .trim(),
        "refs/heads/release/v1"
    );
    assert_eq!(
        git(&bare.0, &["rev-list", "--count", "--all"]).await.trim(),
        "1"
    );
    assert!(git(&bare.0, &["ls-tree", "-r", "release/v1"])
        .await
        .is_empty());
    assert_eq!(
        git(&bare.0, &["rev-list", "--objects", "--all"])
            .await
            .lines()
            .count(),
        2
    );
    assert_ne!(git(&bare.0, &["rev-parse", "release/v1"]).await, head);
}

#[tokio::test]
async fn origin_conflicts_stop_before_vault_or_api() {
    for (key, value) in [
        ("remote.origin.url", "https://github.com/org/other.git"),
        ("remote.origin.pushurl", "git@github.com:other/demo.git"),
        (
            "remote.origin.pushurl",
            "https://github.com.example/org/demo.git",
        ),
        (
            "remote.origin.pushurl",
            "https://github.com/org/demo.git/extra",
        ),
        (
            "url.https://elsewhere.invalid/.pushInsteadOf",
            "https://github.com/",
        ),
    ] {
        let project = TempRepo::create().unwrap();
        let dir = &project.0;
        assert!(git::init(dir, "local").await);
        assert!(git::add_origin(dir, "https://github.com/Org/Demo.git").await);
        git(dir, &["config", "--add", key, value]).await;
        let before = fs::read(dir.join(".git/config")).unwrap();
        let target = fixture(dir, dir);
        let check = target.check(|| panic!("vault")).await;
        assert_eq!(check.status, "origin_mismatch");
        assert!(check.has_origin && !check.ready);
        let result = target
            .ensure(true, || panic!("vault"), |_, _| {})
            .await
            .unwrap();
        assert_eq!(result.status, "origin_mismatch");
        assert!(!result.repo_created && !result.initial_commit_pushed);
        assert_eq!(fs::read(dir.join(".git/config")).unwrap(), before);
    }
}

#[tokio::test]
async fn non_main_ready_or_missing_never_pushes() {
    let project = TempRepo::create().unwrap();
    let bare = TempRepo::create().unwrap();
    git(&bare.0, &["init", "--bare", "--template="]).await;
    let dir = &project.0;
    assert!(git::init(dir, "local").await);
    assert!(git::add_origin(dir, "git@github.com:Org/Demo.git").await);
    git(
        dir,
        &[
            "config",
            "remote.origin.pushurl",
            "ssh://git@github.com/org/demo",
        ],
    )
    .await;
    let target = fixture(dir, &bare.0);
    for _ in 0..2 {
        target.reply("", 200, r#"{"default_branch":"master","size":0}"#);
        target.reply("/branches/master", 200, r#"{"name":"master"}"#);
    }
    let result = target.check(token).await;
    assert!(result.ready);
    let json = serde_json::to_value(result).unwrap();
    assert_eq!(json["defaultBranch"], "master");
    assert_eq!(json["empty"], false);
    let result = target.prepare().await;
    assert_eq!(result.status, "ok");
    assert!(!result.initial_commit_pushed);
    for resource in ["branches", "tags", "commits"] {
        for _ in 0..2 {
            target.missing();
            for list in ["branches", "tags", "commits"] {
                let path = format!("/{list}?per_page=1");
                if list == resource {
                    target.reply(&path, 200, "[{}]");
                    break;
                }
                target.reply(&path, 200, "[]");
            }
        }
        let check = target.check(token).await;
        assert_eq!(check.status, "branch_missing");
        assert_eq!(check.empty, Some(false));
        assert!(!check.ready);
        let result = target.prepare().await;
        assert_eq!(result.status, "branch_missing");
        assert!(!result.initial_commit_pushed);
    }
    assert!(git(&bare.0, &["for-each-ref"]).await.is_empty());
}

#[tokio::test]
async fn created_repo_uses_api_default_and_rechecks_live_refs() {
    let project = TempRepo::create().unwrap();
    let bare = TempRepo::create().unwrap();
    git(&bare.0, &["init", "--bare", "--template="]).await;
    let target = fixture(&project.0, &bare.0);
    target.reply("", 404, "{}");
    let check = target.check(token).await;
    assert_eq!(check.repo_exists, Some(false));
    assert!(check.empty.is_none() && check.default_branch.is_none() && !check.ready);
    target.reply("", 404, "{}");
    target.reply("GET https://api.github.com/user", 200, r#"{"login":"org"}"#);
    target.reply(
        "POST https://api.github.com/user/repos",
        201,
        r#"{"default_branch":"trunk"}"#,
    );
    target.reply("/branches/trunk", 404, "{}");
    target.empty_refs();
    let created = target.prepare().await;
    assert_eq!(created.status, "ok");
    assert!(
        created.repo_created
            && created.git_initialized
            && created.origin_added
            && created.initial_commit_pushed
    );
    assert_eq!(
        git(&project.0, &["symbolic-ref", "HEAD"]).await.trim(),
        "refs/heads/trunk"
    );
    assert!(git(&project.0, &["for-each-ref"]).await.is_empty());
    let before = git(&bare.0, &["for-each-ref"]).await;
    assert!(before.contains("refs/heads/trunk"));
    target.missing();
    target.empty_refs();
    let conflict = target.prepare().await;
    assert_eq!(conflict.status, "branch_missing");
    assert!(!conflict.initial_commit_pushed);
    assert_eq!(git(&bare.0, &["for-each-ref"]).await, before);
}

#[tokio::test]
async fn create_blank_repo_creates_repo_without_pushing_anything() {
    let project = TempRepo::create().unwrap();
    let bare = TempRepo::create().unwrap();
    let dir = &project.0;
    git(&bare.0, &["init", "--bare", "--template="]).await;
    assert!(git::init(dir, "private").await);
    fs::write(dir.join("tracked"), "private history").unwrap();
    git(dir, &["add", "tracked"]).await;
    git(
        dir,
        &[
            "-c",
            "user.name=Local",
            "-c",
            "user.email=local@example.org",
            "commit",
            "-m",
            "private",
        ],
    )
    .await;
    fs::write(dir.join("tracked"), "staged").unwrap();
    git(dir, &["add", "tracked"]).await;
    fs::write(dir.join("tracked"), "unstaged").unwrap();
    fs::write(dir.join("untracked"), "local").unwrap();
    git(dir, &["config", "commit.gpgSign", "true"]).await;
    let head = git(dir, &["rev-parse", "HEAD"]).await;
    let index = fs::read(dir.join(".git/index")).unwrap();
    let target = fixture(dir, &bare.0);
    // (a) 仓库缺失：GET 404 → create → inspect 空（trunk 分支 404 + 空 refs）
    target.reply("", 404, "{}");
    target.reply("GET https://api.github.com/user", 200, r#"{"login":"org"}"#);
    target.reply(
        "POST https://api.github.com/user/repos",
        201,
        r#"{"default_branch":"trunk"}"#,
    );
    target.reply("/branches/trunk", 404, "{}");
    target.empty_refs();
    let result = target.prepare_blank().await;
    assert_eq!(result.status, "ok");
    assert!(result.repo_created && result.origin_added && !result.git_initialized);
    assert!(
        !result.initial_commit_pushed,
        "create_blank_repo 绝不能推空根提交"
    );
    // origin 已关联到真实远端 URL（非 fixture 的 bare push_url）
    assert_eq!(
        git::origin(dir, "org", "demo").await,
        Ok(git::Origin::Matches)
    );
    // 本地 HEAD / 暂存区 / 工作区不变
    assert_eq!(git(dir, &["rev-parse", "HEAD"]).await, head);
    assert_eq!(fs::read(dir.join(".git/index")).unwrap(), index);
    assert_eq!(git(dir, &["show", ":tracked"]).await.trim(), "staged");
    assert_eq!(fs::read_to_string(dir.join("tracked")).unwrap(), "unstaged");
    assert_eq!(fs::read_to_string(dir.join("untracked")).unwrap(), "local");
    assert!(!fs::read_to_string(dir.join(".git/config"))
        .unwrap()
        .contains("fixture"));
    // bare/shared 远端仍为空：没有任何 refs/heads（证明 push_empty_root 未被调用、
    // 本地提交也未被推送）
    assert!(git(&bare.0, &["for-each-ref"]).await.is_empty());
}

#[tokio::test]
async fn create_blank_repo_existing_empty_repo_never_pushes_or_recreates() {
    let project = TempRepo::create().unwrap();
    let bare = TempRepo::create().unwrap();
    git(&bare.0, &["init", "--bare", "--template="]).await;
    let target = fixture(&project.0, &bare.0);
    // (b) 仓库已存在且为空：200（不走 create），inspect 空，不推空根
    target.reply("", 200, r#"{"default_branch":"main","size":0}"#);
    target.reply("/branches/main", 404, "{}");
    target.empty_refs();
    let result = target.prepare_blank().await;
    assert_eq!(result.status, "ok");
    assert!(!result.repo_created && !result.initial_commit_pushed);
    assert!(result.git_initialized && result.origin_added);
    assert_eq!(
        git(&project.0, &["symbolic-ref", "HEAD"]).await.trim(),
        "refs/heads/main"
    );
    assert_eq!(
        git::origin(&project.0, "org", "demo").await,
        Ok(git::Origin::Matches)
    );
    assert!(git(&bare.0, &["for-each-ref"]).await.is_empty());
}

#[tokio::test]
async fn ambiguous_conflict_keeps_empty_unknown() {
    let project = TempRepo::create().unwrap();
    let target = fixture(&project.0, &project.0);
    for _ in 0..2 {
        target.missing();
        target.reply("/branches?per_page=1", 200, "[]");
        target.reply("/tags?per_page=1", 200, "[]");
        target.reply("/commits?per_page=1", 409, "{}");
    }
    let result = target.check(token).await;
    assert_eq!(result.empty, None);
    assert_eq!(result.repo_exists, Some(true));
    assert_eq!(result.http_code, Some(409));
    let result = target.prepare().await;
    assert_eq!(result.status, "http");
    assert!(!result.initial_commit_pushed && !project.0.join(".git").exists());
}
