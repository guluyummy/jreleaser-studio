use super::*;
use std::{fs, process::Command};

fn run(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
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
    run(
        path,
        &["remote", "add", "origin", "git@github.com:Owner/repo.git"],
    );
    run(path, &["commit", "--allow-empty", "-m", "initial"]);
    dir
}

fn add_workflows(path: &Path, files: &[&str]) {
    let folder = path.join(".github/workflows");
    fs::create_dir_all(&folder).unwrap();
    for file in files {
        fs::write(folder.join(file), "name: Test\n").unwrap();
    }
    run(path, &["add", ".github"]);
    run(path, &["commit", "-m", "workflows"]);
}

async fn inspect(path: &Path) -> BuildResult<git::Local> {
    git::inspect(path, "owner", "repo", "v1", None).await
}

async fn fixture() -> (
    tempfile::TempDir,
    tempfile::TempDir,
    git::Remote<'static>,
    git::Local,
) {
    let dir = repo();
    add_workflows(dir.path(), &["release.yml"]);
    let bare = tempfile::tempdir().unwrap();
    let url = bare.path().to_str().unwrap();
    run(
        dir.path(),
        &["clone", "--bare", "--template=", "--no-local", ".", url],
    );
    let remote = git::Remote::new(url.to_owned(), "test-only").await.unwrap();
    let local = inspect(dir.path()).await.unwrap();
    remote.check(&local).await.unwrap();
    (dir, bare, remote, local)
}

#[tokio::test]
async fn check_is_read_only_and_trigger_accepts_optional_confirmation() {
    let (dir, bare, _, local) = fixture().await;
    let execute = |operation| {
        execute_with_remote(
            dir.path(),
            "owner",
            "repo",
            "v1",
            operation,
            bare.path().to_str().unwrap().to_owned(),
            || Ok(Some("test-only".into())),
        )
    };
    let preview = execute(Operation::Check).await.unwrap();
    assert_eq!(preview.head_sha, local.build.head_sha);
    assert_eq!(
        execute(Operation::Trigger(Some("wrong"))).await.err(),
        Some("head_changed")
    );
    for path in [dir.path(), bare.path()] {
        assert!(run(path, &["tag"]).is_empty());
    }
    let result = execute(Operation::Trigger(None)).await.unwrap();
    assert_eq!(result.head_sha, preview.head_sha);
    for path in [dir.path(), bare.path()] {
        assert_eq!(run(path, &["rev-parse", "v1"]), preview.head_sha);
    }
}

#[test]
fn version_is_one_safe_tag() {
    for version in [
        "", "v", "--all", "a:b", "1..2", "1.lock", "1/2", "1 *", "1\n2",
    ] {
        assert_eq!(release_tag(version), Err("invalid_input"));
    }
    assert_eq!(release_tag("v1").unwrap(), "v1");
    assert_eq!(release_tag("1.2-rc+9").unwrap(), "v1.2-rc+9");
}

#[tokio::test]
async fn local_guards_and_workflow_order() {
    let dir = repo();
    let p = dir.path();
    fs::create_dir_all(p.join(".github/workflows")).unwrap();
    fs::write(p.join(".github/workflows/release.yml"), "").unwrap();
    assert_eq!(inspect(p).await.err(), Some("workflow_missing"));
    fs::remove_file(p.join(".github/workflows/release.yml")).unwrap();
    add_workflows(p, &["构建 工作流.yaml", "自动.yml"]);
    assert_eq!(
        inspect(p).await.unwrap().build.workflow,
        ".github/workflows/构建 工作流.yaml"
    );
    add_workflows(p, &["release.yaml", "a.yml"]);
    assert_eq!(
        inspect(p).await.unwrap().build.workflow,
        ".github/workflows/release.yaml"
    );
    add_workflows(p, &["release.yml"]);
    let build = inspect(p).await.unwrap().build;
    assert_eq!(
        serde_json::to_value(build).unwrap(),
        serde_json::json!({"tag":"v1", "headSha":run(p, &["rev-parse","HEAD"]), "workflow":".github/workflows/release.yml"})
    );
    fs::write(p.join("dirty"), "pending").unwrap();
    assert_eq!(inspect(p).await.err(), Some("dirty"));
    fs::remove_file(p.join("dirty")).unwrap();
    run(p, &["checkout", "--detach"]);
    assert_eq!(inspect(p).await.err(), Some("detached"));
    run(
        p,
        &[
            "remote",
            "set-url",
            "--push",
            "origin",
            "https://github.com/other/repo",
        ],
    );
    assert_eq!(inspect(p).await.err(), Some("origin_mismatch"));
    run(p, &["remote", "remove", "origin"]);
    assert_eq!(inspect(p).await.err(), Some("origin_missing"));
}

#[tokio::test]
async fn compares_live_branch_and_confirmed_sha() {
    let (dir, bare, remote, local) = fixture().await;
    let p = dir.path();
    run(p, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    run(bare.path(), &["update-ref", "refs/heads/main", "HEAD~"]);
    assert_eq!(remote.check(&local).await, Err("unpushed"));
    run(p, &["commit", "--allow-empty", "-m", "changed"]);
    assert_eq!(
        git::inspect(p, "owner", "repo", "v1", Some(&local.build.head_sha))
            .await
            .err(),
        Some("head_changed")
    );
    assert_eq!(remote.publish(p, &local.build).await, Err("head_changed"));
    assert!(run(p, &["tag"]).is_empty());
    run(p, &["tag", "v1"]);
    assert_eq!(remote.publish(p, &local.build).await, Err("tag_exists"));
    assert_eq!(run(p, &["rev-parse", "v1"]), run(p, &["rev-parse", "HEAD"]));
}

#[tokio::test]
async fn only_one_tag_and_no_project_hooks() {
    let (dir, bare, remote, local) = fixture().await;
    let p = dir.path();
    run(p, &["tag", "-a", "other", "-m", "other"]);
    run(p, &["config", "push.followTags", "true"]);
    run(p, &["config", "remote.origin.mirror", "true"]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::create_dir_all(p.join(".git/hooks")).unwrap();
        for name in ["pre-push", "reference-transaction"] {
            let hook = p.join(".git/hooks").join(name);
            fs::write(&hook, "#!/bin/sh\ntouch hook-ran\nexit 1\n").unwrap();
            fs::set_permissions(hook, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    remote.publish(p, &local.build).await.unwrap();
    assert!(!p.join("hook-ran").exists());
    assert_eq!(
        run(bare.path(), &["show-ref"]),
        format!(
            "{0} refs/heads/main\n{0} refs/tags/v1",
            local.build.head_sha
        )
    );
    assert_eq!(inspect(p).await.err(), Some("tag_exists"));
    assert_eq!(remote.check(&local).await, Err("tag_exists"));
}

#[tokio::test]
async fn concurrent_remote_tags_are_never_replaced() {
    let (dir, bare, remote, local) = fixture().await;
    for target in ["HEAD~", "HEAD"] {
        run(bare.path(), &["update-ref", "refs/tags/v1", target]);
        assert_eq!(
            remote.publish(dir.path(), &local.build).await,
            Err("tag_exists")
        );
        assert_eq!(
            run(bare.path(), &["rev-parse", "v1"]),
            run(bare.path(), &["rev-parse", target])
        );
        assert!(run(dir.path(), &["tag"]).is_empty());
    }
}

#[tokio::test]
async fn rejection_rolls_back_but_unknown_keeps_tag() {
    let (dir, bare, remote, local) = fixture().await;
    run(bare.path(), &["config", "receive.hideRefs", "refs/tags"]);
    assert_eq!(
        remote.publish(dir.path(), &local.build).await,
        Err("push_failed")
    );
    assert!(run(dir.path(), &["tag"]).is_empty());
    drop(bare);
    assert_eq!(
        remote.publish(dir.path(), &local.build).await,
        Err("push_unknown")
    );
    assert_eq!(run(dir.path(), &["tag"]), "v1");
}
