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
    git::inspect(path, "owner", "repo", "v1", None, Operation::Check).await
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
            BuildSpec {
                dir: dir.path(),
                owner: "owner",
                repo: "repo",
                tag: "v1",
                target: None,
            },
            operation,
            bare.path().to_str().unwrap().to_owned(),
            || Ok(Some("test-only".into())),
            async |_, _| panic!("unexpected dispatch"),
        )
    };
    let preview = execute(Operation::Check).await.unwrap();
    assert_eq!(preview.head_sha, local.build.head_sha);
    assert_eq!(
        execute(Operation::Trigger {
            head: Some("wrong"),
            branch: None
        })
        .await
        .err(),
        Some("head_changed")
    );
    for path in [dir.path(), bare.path()] {
        assert!(run(path, &["tag"]).is_empty());
    }
    let result = execute(Operation::Trigger {
        head: None,
        branch: None,
    })
    .await
    .unwrap();
    assert_eq!(result.head_sha, preview.head_sha);
    for path in [dir.path(), bare.path()] {
        assert_eq!(run(path, &["rev-parse", "v1"]), preview.head_sha);
    }
}

#[tokio::test]
async fn dispatch_checks_pushed_branch_and_ignores_existing_tags() {
    let (dir, bare, remote, _) = fixture().await;
    let p = dir.path();
    let inspect_single =
        || git::inspect(p, "owner", "repo", "v1", Some("windows"), Operation::Check);
    assert_eq!(inspect_single().await.err(), Some("dispatch_unsupported"));
    fs::remove_file(workflow_file(p)).unwrap();
    generate_workflow_template(p.to_str().unwrap()).unwrap();
    let source = fs::read_to_string(workflow_file(p)).unwrap();
    for key in [
        "expected_sha:",
        "request_id:",
        "target:",
        "version:",
        "run-name:",
        "if:",
    ] {
        assert_eq!(
            dispatch::validate(&source.replace(key, "# disabled:")),
            Err("dispatch_unsupported")
        );
    }
    run(p, &["switch", "-c", "feature/build"]);
    run(p, &["commit", "-am", "dispatch"]);
    run(p, &["tag", "v1", "HEAD~"]);
    let local = inspect_single().await.unwrap();
    assert_eq!(remote.check(&local).await, Err("unpushed"));
    let url = bare.path().to_str().unwrap();
    run(p, &["push", url, "feature/build", "v1"]);
    let preview = execute_with_remote(
        BuildSpec {
            dir: p,
            owner: "owner",
            repo: "repo",
            tag: "v1",
            target: Some("windows"),
        },
        Operation::Check,
        url.into(),
        || Ok(Some("test-only".into())),
        async |_, _| panic!("preview must not dispatch"),
    )
    .await
    .unwrap();
    assert!(preview.request_id.is_none());
    let sha = Some(preview.head_sha.as_str());
    let branch = preview.branch.as_deref();
    for (head, branch) in [
        (None, None),
        (None, branch),
        (sha, None),
        (sha, Some("main")),
        (Some("wrong"), branch),
    ] {
        let result = execute_with_remote(
            BuildSpec {
                dir: p,
                owner: "owner",
                repo: "repo",
                tag: "v1",
                target: Some("windows"),
            },
            Operation::Trigger { head, branch },
            url.into(),
            || panic!("invalid confirmation must not read credentials"),
            async |_, _| panic!("invalid confirmation must not dispatch"),
        )
        .await;
        assert_eq!(result.unwrap_err(), "head_changed");
    }
    let mut sent = None;
    let triggered = execute_with_remote(
        BuildSpec {
            dir: p,
            owner: "owner",
            repo: "repo",
            tag: "v1",
            target: Some("windows"),
        },
        Operation::Trigger {
            head: Some(&preview.head_sha),
            branch: preview.branch.as_deref(),
        },
        url.into(),
        || Ok(Some("test-only".into())),
        async |request, _| {
            sent = Some(request.id.clone());
            Ok(())
        },
    )
    .await
    .unwrap();
    let value = serde_json::to_value(triggered).unwrap();
    assert_eq!(value["requestId"], sent.unwrap());
    assert_eq!(value["branch"], "feature/build");
    assert_eq!(value["target"], "windows");
    let request = dispatch::Request::new("owner", "repo", &preview, "windows");
    assert_ne!(
        request.id,
        dispatch::Request::new("owner", "repo", &preview, "windows").id
    );
    assert_eq!(
        request.url,
        "https://api.github.com/repos/owner/repo/actions/workflows/release.yml/dispatches"
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&request.body).unwrap(),
        serde_json::json!({"ref":"feature/build", "inputs":{"target":"windows", "version":"v1", "request_id":request.id,"expected_sha":preview.head_sha}})
    );
    assert_eq!(
        run(bare.path(), &["rev-parse", "v1"]),
        run(p, &["rev-parse", "HEAD~"])
    );
}

fn assert_dispatch_contract(source: &str) {
    assert_eq!(dispatch::validate(source), Ok(()));
    for platform in ["macos", "windows"] {
        let old = format!("github.event_name == 'push' || inputs.target == 'all' || inputs.target == '{platform}'");
        let guarded =
            format!("({old}) && (!inputs.expected_sha || inputs.expected_sha == github.sha)");
        assert_eq!(
            dispatch::validate(&source.replace(&guarded, &old)),
            Err("dispatch_unsupported")
        );
    }
    assert_eq!(
        dispatch::validate(&source.replace("expected_sha:", "other:")),
        Err("dispatch_unsupported")
    );
}

#[test]
fn repository_workflow_binds_dispatch_sha() {
    assert_dispatch_contract(include_str!("../../../.github/workflows/release.yml"));
}

#[test]
fn dispatch_target_and_errors() {
    assert_eq!(dispatch::target(None), Ok(None));
    assert_eq!(dispatch::target(Some("all")), Ok(None));
    assert_eq!(dispatch::target(Some("linux")), Err("invalid_input"));
    assert_eq!(dispatch::classify(204), Ok(()));
    for (code, error) in [
        (401, "auth"),
        (403, "auth"),
        (422, "dispatch_unsupported"),
        (500, "dispatch_failed"),
    ] {
        assert_eq!(dispatch::classify(code), Err(error));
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
        git::inspect(
            p,
            "owner",
            "repo",
            "v1",
            None,
            Operation::Trigger {
                head: Some(&local.build.head_sha),
                branch: None
            }
        )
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

// ---------- generate_workflow_template（template.rs）测试 ----------
// `cloud_build.rs` 尚未声明 `mod template`（由集成方补 mod 与命令），
// 故这里用 `include!` 引入同目录 `template.rs` 作为被测实现；
// 集成后也可改走 `super::template::...`，二选一即可。
mod template_under_test {
    include!("template.rs");
}
use std::path::PathBuf;
use template_under_test::{
    generate_cloud_workflow_template, generate_workflow_template, WorkflowKind,
};

fn workflow_file(dir: &Path) -> PathBuf {
    dir.join(".github").join("workflows").join("release.yml")
}

fn setup_tauri_conf(dir: &Path) {
    let conf = dir.join("src-tauri").join("tauri.conf.json");
    fs::create_dir_all(conf.parent().unwrap()).unwrap();
    fs::write(&conf, "{}").unwrap();
}

#[test]
fn template_tauri_project_generates_tauri_workflow() {
    let dir = tempfile::tempdir().unwrap();
    setup_tauri_conf(dir.path());
    let result = generate_workflow_template(dir.path().to_str().unwrap()).unwrap();
    assert_eq!(result.kind, WorkflowKind::Tauri);
    assert_eq!(result.kind, "tauri");
    assert_eq!(result.kind.as_str(), "tauri");
    let expected = workflow_file(&dir.path().canonicalize().unwrap());
    assert_eq!(Path::new(&result.workflow_path), expected.as_path());
    let value = serde_json::to_value(&result).unwrap();
    assert_eq!(value["kind"], serde_json::json!("tauri"));
    assert!(value["workflowPath"]
        .as_str()
        .unwrap()
        .ends_with("release.yml"));
    let content = fs::read_to_string(&expected).unwrap();
    assert_dispatch_contract(&content);
    let lower = content.to_ascii_lowercase();
    assert!(lower.contains("macos"), "Tauri template must mention macOS");
    assert!(
        lower.contains("windows"),
        "Tauri template must mention Windows"
    );
    assert!(
        content.contains("v*"),
        "Tauri template must trigger on v* tags"
    );
}

#[test]
fn template_generic_project_generates_generic_workflow() {
    let dir = tempfile::tempdir().unwrap();
    let result = generate_cloud_workflow_template(dir.path().to_str().unwrap()).unwrap();
    assert_eq!(result.kind, WorkflowKind::Generic);
    assert_eq!(result.kind, "generic");
    let content = fs::read_to_string(workflow_file(dir.path())).unwrap();
    assert_dispatch_contract(&content);
    assert!(content.contains("v*"));
    assert!(content.contains("contents: read"));
    assert!(content.contains("TODO"));
}

#[test]
fn template_existing_workflow_is_not_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let file = workflow_file(dir.path());
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(&file, "SENTINEL").unwrap();
    assert_eq!(
        generate_workflow_template(dir.path().to_str().unwrap()).err(),
        Some("workflow_exists")
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), "SENTINEL");
    // 以目录形式占用 release.yml 同样算已存在。
    fs::remove_file(&file).unwrap();
    fs::create_dir(&file).unwrap();
    assert_eq!(
        generate_workflow_template(dir.path().to_str().unwrap()).err(),
        Some("workflow_exists")
    );
    assert!(file.is_dir());
}

#[test]
fn template_second_call_returns_workflow_exists() {
    let dir = tempfile::tempdir().unwrap();
    setup_tauri_conf(dir.path());
    generate_workflow_template(dir.path().to_str().unwrap()).unwrap();
    let file = workflow_file(dir.path());
    let content = fs::read_to_string(&file).unwrap();
    assert_eq!(
        generate_workflow_template(dir.path().to_str().unwrap()).err(),
        Some("workflow_exists")
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), content);
}

#[test]
fn template_parent_tauri_root_from_blank_subdir() {
    let parent = tempfile::tempdir().unwrap();
    setup_tauri_conf(parent.path());
    let child = parent.path().join("blank").join("subdir");
    fs::create_dir_all(&child).unwrap();
    let result = generate_workflow_template(child.to_str().unwrap()).unwrap();
    assert_eq!(result.kind, WorkflowKind::Tauri);
    assert!(workflow_file(parent.path()).exists());
    assert!(!workflow_file(&child).exists());
}

#[test]
fn template_stays_inside_nested_repository() {
    let parent = tempfile::tempdir().unwrap();
    setup_tauri_conf(parent.path());
    for name in ["repo", "worktree"] {
        let child = parent.path().join(name);
        fs::create_dir(&child).unwrap();
        if name == "repo" {
            fs::create_dir(child.join(".git")).unwrap();
        } else {
            fs::write(child.join(".git"), "gitdir: ../metadata").unwrap();
        }
        let result = generate_workflow_template(child.to_str().unwrap()).unwrap();
        assert_eq!(result.kind, WorkflowKind::Generic);
        assert!(workflow_file(&child).is_file());
        assert!(!workflow_file(parent.path()).exists());
    }
}

#[test]
fn template_invalid_inputs() {
    assert_eq!(generate_workflow_template("").err(), Some("invalid_input"));
    assert_eq!(
        generate_workflow_template("   ").err(),
        Some("invalid_input")
    );
    assert_eq!(
        generate_workflow_template("/definitely/not/a/project/dir-xyz").err(),
        Some("invalid_project")
    );
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("not-a-dir");
    fs::write(&file, "x").unwrap();
    assert_eq!(
        generate_workflow_template(file.to_str().unwrap()).err(),
        Some("invalid_project")
    );
}

#[test]
fn template_intermediate_regular_file_fails() {
    let dir = tempfile::tempdir().unwrap();
    let blocker = dir.path().join(".github");
    fs::write(&blocker, "not a dir").unwrap();
    assert_eq!(
        generate_workflow_template(dir.path().to_str().unwrap()).err(),
        Some("template_failed")
    );
    assert_eq!(fs::read_to_string(&blocker).unwrap(), "not a dir");
    assert!(!workflow_file(dir.path()).exists());
}

#[cfg(unix)]
#[test]
fn template_symlink_escape_is_rejected() {
    use std::os::unix::fs::symlink;
    let outside = tempfile::tempdir().unwrap();
    fs::create_dir_all(outside.path().join("workflows")).unwrap();

    // 中间目录 `.github` 是指向项目外的 symlink。
    let project = tempfile::tempdir().unwrap();
    symlink(outside.path(), project.path().join(".github")).unwrap();
    let err = generate_workflow_template(project.path().to_str().unwrap()).err();
    assert!(
        matches!(err, Some("unsafe_path") | Some("workflow_exists")),
        "unexpected error: {err:?}"
    );
    assert!(!outside.path().join("workflows/release.yml").exists());

    // `workflows` 本身是 symlink。
    let project2 = tempfile::tempdir().unwrap();
    fs::create_dir_all(project2.path().join(".github")).unwrap();
    symlink(
        outside.path().join("workflows"),
        project2.path().join(".github/workflows"),
    )
    .unwrap();
    let err = generate_workflow_template(project2.path().to_str().unwrap()).err();
    assert!(
        matches!(err, Some("unsafe_path") | Some("workflow_exists")),
        "unexpected error: {err:?}"
    );
    assert!(!outside.path().join("workflows/release.yml").exists());

    // 目标 `release.yml` 本身是 symlink，指向项目外哨兵文件。
    let sentinel = outside.path().join("sentinel.txt");
    fs::write(&sentinel, "SENTINEL").unwrap();
    let project3 = tempfile::tempdir().unwrap();
    let target = workflow_file(project3.path());
    fs::create_dir_all(target.parent().unwrap()).unwrap();
    symlink(&sentinel, &target).unwrap();
    let err = generate_workflow_template(project3.path().to_str().unwrap()).err();
    assert!(
        matches!(err, Some("unsafe_path") | Some("workflow_exists")),
        "unexpected error: {err:?}"
    );
    assert_eq!(fs::read_to_string(&sentinel).unwrap(), "SENTINEL");
    assert_eq!(fs::read_link(&target).unwrap(), sentinel);
}

#[test]
fn dispatch_validate_tolerates_whitespace_reformatting_but_rejects_logic_changes() {
    let source = include_str!("../../../.github/workflows/release.yml");
    let reformatted = source
        .replace(
            "(github.event_name == 'push' || inputs.target == 'all' || inputs.target == 'macos') && (!inputs.expected_sha || inputs.expected_sha == github.sha)",
            "( github.event_name=='push' || inputs.target ==  'all' || inputs.target=='macos' ) && ( !inputs.expected_sha || inputs.expected_sha==github.sha )",
        )
        .replace(
            "(github.event_name == 'push' || inputs.target == 'all' || inputs.target == 'windows') && (!inputs.expected_sha || inputs.expected_sha == github.sha)",
            "(github.event_name=='push'||inputs.target=='all'||inputs.target=='windows')&&(!inputs.expected_sha||inputs.expected_sha==github.sha)",
        );
    assert_eq!(dispatch::validate(&reformatted), Ok(()));

    let weakened = source.replace(
        "&& (!inputs.expected_sha || inputs.expected_sha == github.sha)",
        "",
    );
    assert_eq!(dispatch::validate(&weakened), Err("dispatch_unsupported"));

    let wrong_quote = source.replace("'macos'", "'mac os'");
    assert_eq!(
        dispatch::validate(&wrong_quote),
        Err("dispatch_unsupported")
    );
}

#[tokio::test]
async fn check_tag_absent_blocks_existing_local_or_remote_tag() {
    let dir = repo();
    let remote = tempfile::tempdir().unwrap();
    run(remote.path(), &["init", "--bare", "--template="]);
    run(dir.path(), &["push", remote.path().to_str().unwrap(), "main"]);
    let url = remote.path().to_str().unwrap().to_owned();
    let token = || Ok(Some("ghp_1234567890abcdef".to_owned()));

    assert_eq!(
        check_tag_absent_with_remote(dir.path(), "v0.9.1", url.clone(), token).await,
        Ok("v0.9.1".to_owned())
    );

    run(dir.path(), &["tag", "v0.9.1"]);
    assert_eq!(
        check_tag_absent_with_remote(dir.path(), "v0.9.1", url.clone(), token).await,
        Err("tag_exists")
    );

    run(dir.path(), &["push", &url, "refs/tags/v0.9.1"]);
    run(dir.path(), &["tag", "-d", "v0.9.1"]);
    assert_eq!(
        check_tag_absent_with_remote(dir.path(), "v0.9.1", url, token).await,
        Err("tag_exists")
    );
}
