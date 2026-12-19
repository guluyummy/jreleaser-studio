use super::{git, UploadResult};
use std::path::Path;

const FAILED: &str = "sync_failed";
const RECOVERY: &str = "sync_recovery";

async fn status(dir: &Path) -> UploadResult<Vec<u8>> {
    let out = git::run(git::local(dir).args([
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--ignore-submodules=none",
    ]))
    .await?;
    out.status.success().then_some(out.stdout).ok_or(FAILED)
}

// Git 快进和变基都可能直接覆盖被忽略的文件。不要将大型安装包、密钥等写进 stash。
async fn pull_target(dir: &Path, branch: &str, remote: &str, token: &str) -> UploadResult<String> {
    // 不传排除规则，同时检查普通未跟踪文件，避免恢复时才发现同名冲突。
    let other_files = git::read(dir, &["ls-files", "-z", "--others"])
        .await
        .map_err(|_| FAILED)?;
    let target = git::fetch(dir, branch, remote, token)
        .await
        .map_err(|_| FAILED)?
        .ok_or(FAILED)?;
    if other_files.is_empty() {
        return Ok(target);
    }
    let tree = git::read(dir, &["ls-tree", "-rz", "--name-only", &target])
        .await
        .map_err(|_| FAILED)?;
    // 同时检查文件与目录互换的情况，保守处理大小写不敏感的文件系统。
    let paths: std::collections::BTreeSet<_> =
        tree.split_terminator('\0').map(str::to_lowercase).collect();
    for name in other_files.split_terminator('\0') {
        let name = name.to_lowercase();
        let prefix = format!("{name}/");
        if paths.contains(&name)
            || name
                .match_indices('/')
                .any(|(i, _)| paths.contains(&name[..i]))
            || paths
                .range(prefix.clone()..)
                .next()
                .is_some_and(|p| p.starts_with(&prefix))
        {
            return Err("sync_conflict");
        }
    }
    // 锁定已检查的提交，避免检查后远端又新增同名文件。推送前仍复检分支。
    Ok(target)
}

async fn stash_tip(dir: &Path) -> UploadResult<String> {
    git::read(dir, &["stash", "list", "-1", "--format=%H %gs"]).await
}

// 只按本次创建的对象恢复，不能把用户此前的 stash 当成我们的备份。
async fn save(dir: &Path) -> UploadResult<String> {
    let marker = format!(
        "JRS upload sync {:016x}",
        std::hash::BuildHasher::hash_one(&std::collections::hash_map::RandomState::new(), 0,)
    );
    git::read(
        dir,
        &["stash", "push", "--include-untracked", "-m", &marker],
    )
    .await
    .map_err(|_| RECOVERY)?;
    let tip = stash_tip(dir).await.map_err(|_| RECOVERY)?;
    if !tip.trim_end().ends_with(&marker) {
        return Err(RECOVERY);
    }
    Ok(tip)
}

async fn restore(dir: &Path, tip: &str) -> UploadResult<()> {
    let (oid, _) = tip.split_once(' ').ok_or(RECOVERY)?;
    // apply 可能只恢复一部分（如远端新增了同名文件），失败时保留完整备份。
    git::read(dir, &["stash", "apply", "--index", oid]).await?;
    if stash_tip(dir).await? != tip {
        return Err(RECOVERY);
    }
    git::read(dir, &["stash", "drop", "stash@{0}"]).await?;
    Ok(())
}

fn rebasing(git_dir: &Path) -> bool {
    git_dir.join("rebase-merge").exists() || git_dir.join("rebase-apply").exists()
}

/// 调用方已核验 origin，并确认用户同意同步。
pub(super) async fn pull(
    dir: &Path,
    expected: &super::Revision,
    remote: &str,
    token: &str,
) -> UploadResult<String> {
    expected.verify(dir).await?;
    let branch = expected.branch.as_str();
    let git_dir = git::read(dir, &["rev-parse", "--absolute-git-dir"])
        .await
        .map_err(|_| FAILED)?;
    let git_dir = Path::new(git_dir.trim_end_matches(['\r', '\n']));
    if rebasing(git_dir)
        || ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer"]
            .iter()
            .any(|name| git_dir.join(name).exists())
    {
        return Err(FAILED);
    }
    let target = pull_target(dir, branch, remote, token).await?;
    let head = &expected.head;
    let fast_forward = match head {
        Some(oid) => git::is_ancestor(dir, oid, &target).await?,
        None => true,
    };
    let origin = git::read(dir, &["config", "--get", "remote.origin.url"])
        .await
        .map_err(|_| FAILED)?;
    let origin = origin.trim_end_matches(['\r', '\n']);
    let mut cmd = git::authed(dir, token);
    // SSH origin 也走已经核验的 HTTPS 地址和凭据助手，不改仓库配置。
    if origin != remote && !origin.is_empty() {
        cmd.arg("-c")
            .arg(format!("url.{remote}.insteadOf={origin}"));
    }
    // 变基会生成新对象，用本次操作的 reflog 标记识别分支更新。
    let action = format!(
        "JRS-sync-{:016x}",
        std::hash::BuildHasher::hash_one(&std::collections::hash_map::RandomState::new(), 0)
    );
    cmd.env("GIT_REFLOG_ACTION", &action)
        .env("GIT_EDITOR", "true")
        .args([
            "-c",
            "core.logAllRefUpdates=true",
            "-c",
            "rebase.updateRefs=false",
            "-c",
            "rerere.enabled=false",
            "pull",
            "--rebase",
            "--no-autostash",
            "--no-recurse-submodules",
            "--",
            "origin",
            &target,
        ]);
    let backup = if status(dir).await.map_err(|_| FAILED)?.is_empty() {
        None
    } else {
        // 尚无提交时 stash 不可用，不能在有本地文件时直接拉取。
        if head.is_none() {
            return Err(FAILED);
        }
        expected.verify(dir).await?;
        let tip = save(dir).await?;
        if !status(dir).await.map_err(|_| RECOVERY)?.is_empty() {
            return Err(RECOVERY);
        }
        Some(tip)
    };

    // 仅在确认恢复位置安全后才返回同步结果。此前的任何异常都要提示备份未恢复。
    let checked = async {
        expected.verify(dir).await?;
        let result = git::run(&mut cmd).await;
        let outcome = if matches!(&result, Ok(out) if out.status.success()) {
            let synced = git::head_sha(dir).await?.ok_or("repo_changed")?;
            if !fast_forward {
                let last = git::read(
                    dir,
                    &[
                        "reflog",
                        "show",
                        "-1",
                        "--format=%H %gs",
                        &format!("refs/heads/{branch}"),
                    ],
                )
                .await?;

                if !last.starts_with(&format!("{synced} {action}")) {
                    return Err("repo_changed");
                }
            }
            if git::current_branch(dir).await.map_err(|_| "repo_changed")? != branch
                || !git::is_ancestor(dir, &target, &synced).await?
                || (fast_forward && synced != target)
            {
                return Err("repo_changed");
            }
            Ok(synced)
        } else {
            let conflict = result.as_ref().is_ok_and(|out| {
                [&out.stdout, &out.stderr].iter().any(|bytes| {
                    let text = String::from_utf8_lossy(bytes);
                    text.contains("CONFLICT") || text.contains("could not apply")
                })
            });
            if rebasing(git_dir) {
                git::read(dir, &["rebase", "--abort"])
                    .await
                    .map_err(|_| RECOVERY)?;
            }
            expected.verify(dir).await?;
            if !status(dir).await.map_err(|_| RECOVERY)?.is_empty() {
                return Err(RECOVERY);
            }
            Err(if conflict { "sync_conflict" } else { FAILED })
        };
        Ok(outcome)
    }
    .await;
    finish_sync(dir, expected, backup.as_deref(), checked).await
}

// 外层错误表示无法确认恢复位置，内层错误表示同步失败但已安全回到原提交。
async fn finish_sync(
    dir: &Path,
    expected: &super::Revision,
    backup: Option<&str>,
    checked: UploadResult<UploadResult<String>>,
) -> UploadResult<String> {
    let Some(tip) = backup else {
        return checked?;
    };
    let outcome = checked.map_err(|_| RECOVERY)?;
    let destination = super::Revision {
        branch: expected.branch.clone(),
        head: outcome
            .as_ref()
            .ok()
            .cloned()
            .or_else(|| expected.head.clone()),
    };
    destination.verify(dir).await.map_err(|_| RECOVERY)?;
    restore(dir, tip).await.map_err(|_| RECOVERY)?;
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    async fn run(dir: &Path, args: &[&str]) -> String {
        git::read(dir, args)
            .await
            .unwrap_or_else(|_| panic!("{args:?}"))
            .trim_end()
            .to_owned()
    }

    async fn revision(dir: &Path) -> crate::upload_code::Revision {
        crate::upload_code::Revision {
            branch: "main".into(),
            head: git::head_sha(dir).await.unwrap(),
        }
    }

    async fn setup(remote_file: &str) -> (TempDir, TempDir) {
        let upstream = tempfile::tempdir().unwrap();
        let local = tempfile::tempdir().unwrap();
        let src = upstream.path();
        let dst = local.path();
        for path in [src, dst] {
            run(path, &["init", "--template=", "-b", "main"]).await;
            run(path, &["config", "user.name", "Test"]).await;
            run(path, &["config", "user.email", "test@example.invalid"]).await;
            run(path, &["config", "commit.gpgsign", "false"]).await;
        }
        fs::write(src.join("tracked"), "base").unwrap();
        run(src, &["add", "."]).await;
        run(src, &["commit", "-m", "base"]).await;
        run(dst, &["pull", src.to_str().unwrap(), "main"]).await;
        run(
            dst,
            &["remote", "add", "origin", "git@github.com:Owner/repo.git"],
        )
        .await;
        fs::write(src.join(remote_file), "upstream").unwrap();
        run(src, &["add", "."]).await;
        run(src, &["commit", "-m", "upstream"]).await;
        (local, upstream)
    }

    async fn dirty(dir: &Path) {
        fs::write(dir.join("tracked"), "previous").unwrap();
        run(dir, &["stash", "push", "-m", "previous"]).await;
        fs::write(dir.join("tracked"), "index").unwrap();
        run(dir, &["add", "tracked"]).await;
        fs::write(dir.join("tracked"), "working").unwrap();
        fs::write(dir.join("new file"), "local").unwrap();
    }

    async fn assert_restored(dir: &Path) {
        assert_eq!(run(dir, &["show", ":tracked"]).await, "index");
        assert_eq!(fs::read(dir.join("tracked")).unwrap(), b"working");
        assert_eq!(fs::read(dir.join("new file")).unwrap(), b"local");
        assert_eq!(
            run(dir, &["stash", "list", "--format=%gs"]).await,
            "On main: previous"
        );
    }

    #[tokio::test]
    async fn changed_branch_after_backup_requires_manual_recovery() {
        let (local, _upstream) = setup("remote").await;
        let dir = local.path();
        let expected = revision(dir).await;
        dirty(dir).await;
        let tip = save(dir).await.unwrap();
        run(dir, &["checkout", "-b", "other"]).await;
        for checked in [
            Err("repo_changed"),
            Err("git_failed"),
            Ok(Ok(expected.head.clone().unwrap())),
            Ok(Err("sync_conflict")),
        ] {
            assert_eq!(
                finish_sync(dir, &expected, Some(&tip), checked).await,
                Err(RECOVERY)
            );
            assert_eq!(stash_tip(dir).await.unwrap(), tip);
            assert!(status(dir).await.unwrap().is_empty());
            assert_eq!(run(dir, &["show", ":tracked"]).await, "base");
        }
        assert_eq!(
            finish_sync(dir, &expected, None, Err("repo_changed")).await,
            Err("repo_changed")
        );
        run(dir, &["checkout", "main"]).await;
        restore(dir, &tip).await.unwrap();
        assert_restored(dir).await;
    }

    #[tokio::test]
    async fn behind_restores_index_worktree_and_untracked_with_ssh_origin() {
        let (local, upstream) = setup("remote").await;
        let dir = local.path();
        fs::create_dir_all(dir.join(".git/info")).unwrap();
        fs::write(dir.join(".git/info/exclude"), "*.dmg\n").unwrap();
        fs::write(dir.join("other.dmg"), "installer").unwrap();
        dirty(dir).await;
        pull(
            dir,
            &revision(dir).await,
            upstream.path().to_str().unwrap(),
            "fake",
        )
        .await
        .unwrap();
        assert_eq!(fs::read(dir.join("remote")).unwrap(), b"upstream");
        assert_eq!(fs::read(dir.join("other.dmg")).unwrap(), b"installer");
        assert_eq!(
            run(dir, &["remote", "get-url", "origin"]).await,
            "git@github.com:Owner/repo.git"
        );
        assert_restored(dir).await;
    }

    #[tokio::test]
    async fn rebase_conflict_aborts_and_restores() {
        let (local, upstream) = setup("both").await;
        let dir = local.path();
        fs::write(dir.join("both"), "local").unwrap();
        run(dir, &["add", "both"]).await;
        run(dir, &["commit", "-m", "local"]).await;
        let before = git::head_sha(dir).await.unwrap();
        dirty(dir).await;
        assert_eq!(
            pull(
                dir,
                &revision(dir).await,
                upstream.path().to_str().unwrap(),
                "fake"
            )
            .await,
            Err("sync_conflict")
        );
        assert_eq!(git::head_sha(dir).await.unwrap(), before);
        assert!(!rebasing(&dir.join(".git")));
        assert_eq!(fs::read(dir.join("both")).unwrap(), b"local");
        assert_restored(dir).await;
    }

    #[tokio::test]
    async fn untracked_collision_is_detected_before_stashing() {
        let (local, upstream) = setup("new file").await;
        let dir = local.path();
        dirty(dir).await;
        assert_eq!(
            pull(
                dir,
                &revision(dir).await,
                upstream.path().to_str().unwrap(),
                "fake"
            )
            .await,
            Err("sync_conflict")
        );
        assert_restored(dir).await;
    }

    #[tokio::test]
    async fn failed_index_restore_keeps_full_backup() {
        let (local, upstream) = setup("tracked").await;
        let dir = local.path();
        dirty(dir).await;
        assert_eq!(
            pull(
                dir,
                &revision(dir).await,
                upstream.path().to_str().unwrap(),
                "fake"
            )
            .await,
            Err(RECOVERY)
        );
        for (spec, expected) in [
            ("stash^3:new file", "local"),
            ("stash^2:tracked", "index"),
            ("stash:tracked", "working"),
        ] {
            assert_eq!(run(dir, &["show", spec]).await, expected);
        }
    }

    #[tokio::test]
    async fn ignored_installer_is_never_overwritten() {
        let (local, upstream) = setup("build.dmg").await;
        let dir = local.path();
        fs::create_dir_all(dir.join(".git/info")).unwrap();
        fs::write(dir.join(".git/info/exclude"), "*.dmg\n").unwrap();
        fs::write(dir.join("build.dmg"), "installer").unwrap();
        let before = git::head_sha(dir).await.unwrap();
        dirty(dir).await;
        assert_eq!(
            pull(
                dir,
                &revision(dir).await,
                upstream.path().to_str().unwrap(),
                "fake"
            )
            .await,
            Err("sync_conflict")
        );
        assert_eq!(git::head_sha(dir).await.unwrap(), before);
        assert_eq!(fs::read(dir.join("build.dmg")).unwrap(), b"installer");
        assert_restored(dir).await;
    }

    #[tokio::test]
    async fn fetch_failure_restores_changes() {
        let (local, upstream) = setup("remote").await;
        let dir = local.path();
        dirty(dir).await;
        let missing = upstream.path().join("absent");
        assert_eq!(
            pull(dir, &revision(dir).await, missing.to_str().unwrap(), "fake").await,
            Err(FAILED)
        );
        assert_restored(dir).await;
    }
}
