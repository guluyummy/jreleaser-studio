use super::git;
use super::*;
use std::{fs, process::Command as StdCommand};

fn run(dir: &Path, args: &[&str]) -> String {
    let out = StdCommand::new("git")
        .current_dir(dir)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap())
        .env("HOME", dir)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{args:?} {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

fn repo() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path();
    run(path, &["init", "--template=", "-b", "main"]);
    run(path, &["remote", "add", "origin", "git@github.com:Owner/repo.git"]);
    run(path, &["commit", "--allow-empty", "-m", "initial"]);
    dir
}

fn clone_as_bare(dir: &Path) -> tempfile::TempDir {
    let bare = tempfile::tempdir().unwrap();
    let url = bare.path().to_str().unwrap();
    run(dir, &["clone", "--bare", "--template=", "--no-local", ".", url]);
    bare
}

/// file:// 远端不需要凭据：execute 的 Token 读取用固定假值代替钥匙串。
fn fake_token() -> impl FnOnce() -> Result<Option<String>, String> {
    || Ok(Some("test-only-not-a-real-token".into()))
}

async fn upload(
    dir: &Path,
    bare: &Path,
    message: Option<&str>,
    include_untracked: Option<bool>,
) -> UploadResult<UploadCodeResult> {
    // 把 file:// bare 仓库当作 origin 目标：execute 内部用 owner/repo 拼
    // https URL，这里改为直接走 git 层，用同一套体检/提交/推送逻辑。
    let branch = git::current_branch(dir).await?;
    assert!(matches!(
        crate::repo_setup::git::origin(dir, "owner", "repo").await,
        Ok(crate::repo_setup::git::Origin::Matches)
    ));
    let url = format!("file://{}", bare.to_str().unwrap());
    let token = fake_token()().unwrap().unwrap();
    upload_to(
        dir,
        branch,
        url,
        &token,
        message.unwrap_or(""),
        include_untracked.unwrap_or(true),
        true,
        UploadOptions {
            identity_name: Some("Test"),
            identity_email: Some("test@example.invalid"),
            sync_remote: false,
        },
    )
    .await
}

#[tokio::test]
async fn dirty_worktree_is_committed_and_pushed_with_untracked_by_default() {
    let dir = repo();
    let p = dir.path();
    fs::write(p.join("tracked.txt"), "v1").unwrap();
    run(p, &["add", "tracked.txt"]);
    run(p, &["commit", "-m", "tracked"]);
    // 已跟踪改动 + 未跟踪新文件 + 被忽略文件。
    fs::write(p.join(".gitignore"), "ignored.txt\n").unwrap();
    run(p, &["add", ".gitignore"]);
    run(p, &["commit", "-m", "ignore"]);
    let bare = clone_as_bare(p);
    fs::write(p.join("tracked.txt"), "v2").unwrap();
    fs::write(p.join("new.txt"), "new").unwrap();
    fs::write(p.join("ignored.txt"), "ignored").unwrap();

    let result = upload(p, bare.path(), None, None).await.unwrap();
    assert_eq!(result.status, "ok");
    assert!(result.committed);
    assert!(result.pushed);
    let head = result.commit.unwrap();
    // 未跟踪文件进了提交，被忽略文件没有。
    let names = run(p, &["show", "--name-only", "--pretty=format:", "HEAD"]);
    let mut names: Vec<&str> = names.lines().collect();
    names.sort_unstable();
    assert_eq!(names, vec!["new.txt", "tracked.txt"]);
    assert!(!run(p, &["ls-files"]).lines().any(|f| f == "ignored.txt"));
    assert_eq!(run(bare.path(), &["rev-parse", "refs/heads/main"]), head);
    let _ = bare;
}

#[tokio::test]
async fn clean_tree_skips_empty_commit_but_still_pushes() {
    let dir = repo();
    let p = dir.path();
    let bare = clone_as_bare(p);
    let result = upload(p, bare.path(), Some("custom"), None).await.unwrap();
    assert!(!result.committed);
    assert!(result.pushed);
    assert_eq!(
        run(bare.path(), &["rev-parse", "refs/heads/main"]),
        run(p, &["rev-parse", "HEAD"])
    );
}

#[tokio::test]
async fn opt_out_leaves_untracked_files_alone() {
    let dir = repo();
    let p = dir.path();
    fs::write(p.join("tracked.txt"), "v1").unwrap();
    run(p, &["add", "tracked.txt"]);
    run(p, &["commit", "-m", "tracked"]);
    let bare = clone_as_bare(p);
    fs::write(p.join("tracked.txt"), "v2").unwrap();
    fs::write(p.join("new.txt"), "new").unwrap();

    let result = upload(p, bare.path(), None, Some(false)).await.unwrap();
    assert!(result.committed);
    // 未跟踪文件不在提交里，也还在工作区。
    assert!(!run(p, &["show", "--name-only", "--pretty=format:", "HEAD"])
        .lines()
        .any(|f| f == "new.txt"));
    assert!(p.join("new.txt").exists());
    let _ = bare;
}

#[tokio::test]
async fn behind_and_diverged_never_discard_local_work() {
    let dir = repo();
    let p = dir.path();
    let bare = clone_as_bare(p);
    let before = run(p, &["rev-parse", "HEAD"]);
    // 远端先进一步 → behind：在提交前拦截，工作区原样保留。
    let other = tempfile::tempdir().unwrap();
    run(other.path(), &["clone", bare.path().to_str().unwrap(), "."]);
    fs::write(other.path().join("remote.txt"), "remote").unwrap();
    run(other.path(), &["add", "remote.txt"]);
    run(other.path(), &["commit", "-m", "remote"]);
    run(other.path(), &["push", "origin", "HEAD:main"]);
    let advanced = run(bare.path(), &["rev-parse", "refs/heads/main"]);
    assert_ne!(advanced, before);
    fs::write(p.join("local.txt"), "local").unwrap();

    // behind 在提交前拦截：本地尚未做任何改动，未跟踪文件原样保留。
    assert_eq!(
        upload(p, bare.path(), None, None).await.err(),
        Some("behind")
    );
    assert_eq!(run(p, &["rev-parse", "HEAD"]), before);
    assert!(p.join("local.txt").exists());
    assert_eq!(run(bare.path(), &["rev-parse", "refs/heads/main"]), advanced);

    // 本地提交一步 → diverged，同样拦截且不丢代码。
    run(p, &["add", "local.txt"]);
    run(p, &["commit", "-m", "local"]);
    let local_head = run(p, &["rev-parse", "HEAD"]);
    assert_eq!(
        upload(p, bare.path(), None, None).await.err(),
        Some("diverged")
    );
    assert_eq!(run(p, &["rev-parse", "HEAD"]), local_head);
    assert_eq!(run(bare.path(), &["rev-parse", "refs/heads/main"]), advanced);

    // 明确点击同步后，原提交变基、未提交的源码继续上传，产物仍排除。
    fs::write(p.join("next.txt"), "next").unwrap();
    fs::write(p.join("build.dmg"), "installer").unwrap();
    let result = upload_to(
        p,
        "main".into(),
        format!("file://{}", bare.path().display()),
        &fake_token()().unwrap().unwrap(),
        "after sync",
        true,
        true,
        UploadOptions {
            sync_remote: true,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(result.committed && result.pushed);
    assert_eq!(
        run(bare.path(), &["log", "-1", "--format=%s"]),
        "after sync"
    );
    assert_eq!(
        run(bare.path(), &["ls-tree", "--name-only", "HEAD"]),
        "local.txt\nnext.txt\nremote.txt"
    );
    assert_eq!(
        fs::read_to_string(p.join("build.dmg")).unwrap(),
        "installer"
    );
}

#[tokio::test]
async fn push_rejection_keeps_local_commit() {
    let dir = repo();
    let p = dir.path();
    let bare = clone_as_bare(p);
    // 远端保护：拒绝一切分支更新，模拟分支保护/权限拦截。
    run(
        bare.path(),
        &[
            "config",
            "receive.denyCurrentBranch",
            "refuse",
        ],
    );
    let hook = bare.path().join("hooks/pre-receive");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::write(&hook, "#!/bin/sh\necho blocked >&2\nexit 1\n").unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    fs::write(p.join("local.txt"), "local").unwrap();
    let result = upload(p, bare.path(), None, None).await;
    // file:// 直连不走 credential helper；拒绝类错误只要求“报错且不丢代码”。
    assert!(result.is_err());
    assert!(p.join("local.txt").exists());
    assert!(run(p, &["log", "--oneline"]).contains("upload"));
}

#[tokio::test]
async fn detached_head_origin_mismatch_and_identity_are_reported() {
    let dir = repo();
    let p = dir.path();
    run(p, &["checkout", "--detach"]);
    assert_eq!(git::current_branch(p).await.err(), Some("detached"));
    run(p, &["checkout", "main"]);
    run(
        p,
        &[
            "remote",
            "set-url",
            "origin",
            "https://github.com/other/repo.git",
        ],
    );
    assert!(matches!(
        crate::repo_setup::git::origin(p, "owner", "repo").await,
        Ok(crate::repo_setup::git::Origin::Mismatch)
    ));
    run(p, &["remote", "set-url", "origin", "git@github.com:Owner/repo.git"]);
    // 没有用户身份时提交返回 identity，而不是 git_failed。
    let out = StdCommand::new("git")
        .current_dir(p)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap())
        .env("HOME", p)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args(["config", "--unset", "user.name"])
        .output()
        .unwrap();
    let _ = out;
    fs::write(p.join("a.txt"), "a").unwrap();
    // 全局可能有身份：只断言“成功提交 或 identity”，绝不接受静默丢改动。
    match git::commit_all(p, "msg", true, true).await {
        Ok(true) => assert!(p.join("a.txt").exists()),
        Err("identity") => assert!(p.join("a.txt").exists()),
        other => panic!("unexpected: {other:?}"),
    }
}

#[tokio::test]
async fn filtered_upload_preserves_staging_and_pushes_only_source() {
    let dir = repo();
    let p = dir.path();
    fs::write(p.join("tracked.msi"), "original").unwrap();
    run(p, &["add", "."]);
    run(p, &["commit", "-m", "existing installer"]);
    let bare = clone_as_bare(p);
    fs::create_dir(p.join("nested")).unwrap();
    for path in ["nested/a [1].ZIP", "local.dmg", "setup.ExE", "tracked.msi"] {
        fs::write(p.join(path), "staged").unwrap();
    }
    run(p, &["add", "local.dmg", "tracked.msi"]);
    fs::write(p.join("tracked.msi"), "unstaged").unwrap();
    fs::File::create(p.join("large.bin"))
        .unwrap()
        .set_len(50 * 1024 * 1024)
        .unwrap();
    fs::write(p.join("source.txt"), "source").unwrap();
    let preview = check_upload_code(
        p.to_str().unwrap().into(),
        "Owner".into(),
        "repo".into(),
        None,
    )
        .await
        .unwrap();
    let mut files = preview.excluded_files;
    files.sort();
    assert_eq!(
        files,
        [
            "large.bin",
            "local.dmg",
            "nested/a [1].ZIP",
            "setup.ExE",
            "tracked.msi"
        ]
    );
    assert!(upload(p, bare.path(), None, None).await.unwrap().committed);
    assert_eq!(
        run(bare.path(), &["ls-tree", "-r", "--name-only", "HEAD"]),
        "source.txt\ntracked.msi"
    );
    assert_eq!(run(p, &["show", "HEAD:tracked.msi"]), "original");
    assert_eq!(run(p, &["show", ":tracked.msi"]), "staged");
    assert_eq!(
        fs::read_to_string(p.join("tracked.msi")).unwrap(),
        "unstaged"
    );
    assert_eq!(
        run(p, &["diff", "--cached", "--name-only"]),
        "local.dmg\ntracked.msi"
    );
    assert!(!git::commit_all(p, "nothing left", true, true)
        .await
        .unwrap());
}

#[tokio::test]
async fn cached_removal_survives_and_opt_out_respects_gitignore() {
    let dir = repo();
    let p = dir.path();
    fs::write(p.join("old build.dmg"), "installer").unwrap();
    run(p, &["add", "."]);
    run(p, &["commit", "-m", "installer"]);
    fs::write(p.join(".gitignore"), "*.dmg\n").unwrap();
    run(p, &["rm", "--cached", "--", "old build.dmg"]);
    fs::write(p.join("new.zip"), "archive").unwrap();
    assert_eq!(
        git::upload_preview(p, true).await.unwrap().ignored,
        ["old build.dmg"]
    );
    assert!(git::commit_all(p, "cleanup", true, true).await.unwrap());
    assert_eq!(run(p, &["ls-files"]), ".gitignore");
    assert!(p.join("old build.dmg").is_file());
    assert!(!git::commit_all(p, "tracked only", false, false)
        .await
        .unwrap());
    assert!(git::commit_all(p, "opt out", true, false).await.unwrap());
    assert_eq!(run(p, &["ls-files"]), ".gitignore\nnew.zip");
}

#[tokio::test]
async fn first_upload_skips_artifacts_without_creating_an_empty_commit() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    run(p, &["init", "--template=", "-b", "main"]);
    fs::write(p.join("only.zip"), "archive").unwrap();
    assert!(!git::commit_all(p, "empty", true, true).await.unwrap());
    assert_eq!(git::head_sha(p).await.unwrap(), None);
    fs::write(p.join("code"), "source").unwrap();
    assert!(git::commit_all(p, "first", true, true).await.unwrap());
    assert_eq!(run(p, &["ls-files"]), "code");
}

#[test]
fn execute_rejects_bad_input() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    // 非法 owner / 过长 message / 非仓库目录。
    assert_eq!(
        rt.block_on(execute(
            "/tmp",
            "bad owner",
            "repo",
            None,
            true,
            true,
            UploadOptions::default(),
            fake_token()
        ))
        .err(),
        Some("invalid_input")
    );
    assert_eq!(
        rt.block_on(execute(
            "/tmp",
            "owner",
            "repo",
            Some(&"x".repeat(201)),
            true,
            true,
            UploadOptions::default(),
            fake_token()
        ))
        .err(),
        Some("invalid_input")
    );
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(
        rt.block_on(execute(
            empty.path().to_str().unwrap(),
            "owner",
            "repo",
            None,
            true,
            true,
            UploadOptions::default(),
            fake_token()
        ))
        .err(),
        Some("invalid_project")
    );
}
