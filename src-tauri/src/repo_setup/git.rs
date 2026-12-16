use std::collections::hash_map::RandomState;
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

use super::{FALLBACK_COMMIT_EMAIL, FALLBACK_COMMIT_NAME, INITIAL_COMMIT_MESSAGE};

pub(super) struct TempRepo(pub(super) PathBuf);

impl TempRepo {
    pub(super) fn create() -> std::io::Result<Self> {
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        // Atomic creation only. Never reuse or clean up a pre-existing directory.
        let random = RandomState::new();
        let path = std::env::temp_dir().join(format!(
            "jrs-{:016x}{:016x}",
            random.hash_one(0),
            random.hash_one(1)
        ));
        builder.create(&path)?;
        Ok(Self(path))
    }
}

impl Drop for TempRepo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

// Do not inherit GIT_DIR, index/object overrides, config injection, tracing or askpass.
// Local inspection needs the user's normal URL rewrites. The push gets a clean HOME.
pub(crate) fn command(dir: &Path, isolated: bool) -> Command {
    let mut cmd = Command::new("git");
    cmd.env_clear();
    for key in [
        "PATH",
        "SystemRoot",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "TEMP",
        "TMP",
        "TMPDIR",
        "HOME",
        "USERPROFILE",
        "XDG_CONFIG_HOME",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    if isolated {
        cmd.env("HOME", dir)
            .env("USERPROFILE", dir)
            .env("XDG_CONFIG_HOME", dir)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .env("GIT_ATTR_NOSYSTEM", "1")
            .args([
                "-c",
                "core.hooksPath=disabled-hooks",
                "-c",
                "commit.gpgSign=false",
                "-c",
                "http.followRedirects=false",
            ]);
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .arg("-C")
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    cmd
}

async fn run(cmd: &mut Command) -> Option<Vec<u8>> {
    let output = tokio::time::timeout(Duration::from_secs(60), cmd.output())
        .await
        .ok()?
        .ok()?;
    output.status.success().then_some(output.stdout)
}

fn matches_target(url: &str, owner: &str, repo: &str) -> bool {
    let url = url.to_ascii_lowercase();
    let Some(path) = [
        "https://github.com/",
        "git@github.com:",
        "ssh://git@github.com/",
        "ssh://git@github.com:22/",
    ]
    .iter()
    .find_map(|prefix| url.strip_prefix(prefix)) else {
        return false;
    };
    let path = path.strip_suffix('/').unwrap_or(path);
    let expected = format!("{owner}/{repo}");
    path.eq_ignore_ascii_case(&expected)
        || path
            .strip_suffix(".git")
            .is_some_and(|p| p.eq_ignore_ascii_case(&expected))
}

#[derive(PartialEq, Debug)]
pub(crate) enum Origin {
    Absent,
    Matches,
    Mismatch,
}

pub(crate) async fn origin(dir: &Path, owner: &str, repo: &str) -> Result<Origin, ()> {
    if !dir.join(".git").try_exists().map_err(|_| ())? {
        return Ok(Origin::Absent);
    }
    let mut cmd_remote = command(dir, false);
    cmd_remote.arg("remote");
    let mut cmd_config = command(dir, false);
    cmd_config.args([
        "config",
        "-z",
        "--get-regexp",
        "^remote\\.origin\\.(url|pushurl)$",
    ]);
    let mut cmd_fetch = command(dir, false);
    cmd_fetch.args(["remote", "get-url", "--all", "origin"]);
    let mut cmd_push = command(dir, false);
    cmd_push.args(["remote", "get-url", "--push", "--all", "origin"]);
    let (remotes, raw, fetch_urls, push_urls) = tokio::join!(
        run(&mut cmd_remote),
        run(&mut cmd_config),
        run(&mut cmd_fetch),
        run(&mut cmd_push),
    );
    let remotes = remotes.ok_or(())?;
    if !remotes.split(|b| *b == b'\n').any(|name| name == b"origin") {
        return Ok(Origin::Absent);
    }
    // Check every configured URL (NUL-delimited, including embedded newlines),
    // then check the effective fetch and push destinations after Git rewrites.
    let Some(raw) = raw else {
        return Ok(Origin::Mismatch);
    };
    let mut fetch = false;
    for entry in raw.split(|b| *b == 0).filter(|s| !s.is_empty()) {
        let Some((key, url)) = std::str::from_utf8(entry)
            .ok()
            .and_then(|s| s.split_once('\n'))
        else {
            return Ok(Origin::Mismatch);
        };
        fetch |= key == "remote.origin.url";
        if !matches_target(url, owner, repo) {
            return Ok(Origin::Mismatch);
        }
    }
    if !fetch {
        return Ok(Origin::Mismatch);
    }
    for urls in [fetch_urls, push_urls] {
        let urls = urls.ok_or(())?;
        if urls.is_empty()
            || !std::str::from_utf8(&urls)
                .is_ok_and(|s| s.lines().all(|url| matches_target(url, owner, repo)))
        {
            return Ok(Origin::Mismatch);
        }
    }
    Ok(Origin::Matches)
}

pub(super) async fn add_origin(dir: &Path, url: &str) -> bool {
    run(command(dir, false).args(["remote", "add", "origin", url]))
        .await
        .is_some()
}

pub(crate) async fn init(dir: &Path, branch: &str) -> bool {
    run(command(dir, true).args(["init", "--template=", "-b", branch]))
        .await
        .is_some()
}

// The helper is constant. Only the push child receives the secret, and only
// `get` writes it to Git's credential pipe. No store/erase side effects.
pub(crate) const HELPER: &str = r#"credential.helper=!f() { if test "$1" = get; then printf '%s\n' 'username=x-access-token' "password=$JRS_PUSH_TOKEN"; fi; }; f"#;

pub(super) async fn push_empty_root(
    url: &str,
    branch: &str,
    token: &str,
) -> Result<bool, &'static str> {
    let temp = TempRepo::create().map_err(|_| "git_failed")?;
    let dir = &temp.0;
    if !init(dir, branch).await {
        return Err("git_failed");
    }
    let mut commit = command(dir, true);
    commit
        .env("GIT_AUTHOR_NAME", FALLBACK_COMMIT_NAME)
        .env("GIT_COMMITTER_NAME", FALLBACK_COMMIT_NAME)
        .env("GIT_AUTHOR_EMAIL", FALLBACK_COMMIT_EMAIL)
        .env("GIT_COMMITTER_EMAIL", FALLBACK_COMMIT_EMAIL)
        .args(["commit", "--allow-empty", "-m", INITIAL_COMMIT_MESSAGE]);
    run(&mut commit).await.ok_or("git_failed")?;
    let authenticated = || {
        let mut cmd = command(dir, true);
        cmd.env("JRS_PUSH_TOKEN", token)
            .args(["-c", "credential.helper=", "-c", HELPER]);
        cmd
    };
    // API metadata may have gone stale during setup. Refuse even other branches
    // or tags. The final ordinary push also rejects a conflicting root.
    let refs = run(authenticated().args(["ls-remote", "--", url]))
        .await
        .ok_or("git_failed")?;
    let target = format!("refs/heads/{branch}");
    if !refs.is_empty() {
        if refs
            .split(|b| *b == b'\n')
            .any(|line| line.ends_with(format!("\t{target}").as_bytes()))
        {
            return Ok(false);
        }
        return Err("branch_missing");
    }
    run(authenticated().args(["push", "--", url, &format!("HEAD:{target}")]))
        .await
        .ok_or("git_failed")?;
    Ok(true)
}
