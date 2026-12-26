use super::{BuildResult, CloudBuild, Operation};
use crate::repo_setup::git::{command, init, origin, Origin, HELPER};
use std::{
    path::Path,
    process::{Output, Stdio},
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

pub(super) struct Local {
    pub branch: String,
    pub build: CloudBuild,
}

fn local(dir: &Path) -> Command {
    let mut cmd = command(dir, false);
    cmd.env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            if cfg!(windows) {
                "core.hooksPath=NUL"
            } else {
                "core.hooksPath=/dev/null"
            },
        ]);
    cmd
}

async fn run(cmd: &mut Command) -> BuildResult<Output> {
    timeout(Duration::from_secs(60), cmd.output())
        .await
        .map_err(|_| "git_failed")?
        .map_err(|_| "git_failed")
}

async fn read(dir: &Path, args: &[&str]) -> BuildResult<String> {
    let out = run(local(dir).args(args)).await?;
    if !out.status.success() {
        return Err("git_failed");
    }
    Ok(String::from_utf8(out.stdout)
        .map_err(|_| "git_failed")?
        .trim_end_matches(['\r', '\n'])
        .to_owned())
}

pub(super) async fn ensure_local_tag_absent(dir: &Path, tag: &str) -> BuildResult<()> {
    if !dir.join(".git").exists() {
        return Ok(());
    }
    ensure_absent(dir, &format!("refs/tags/{tag}")).await
}

async fn ensure_absent(dir: &Path, reference: &str) -> BuildResult<()> {
    let out = run(local(dir).args(["show-ref", "--verify", "--quiet", reference])).await?;
    match out.status.code() {
        Some(1) => Ok(()),
        Some(0) => Err("tag_exists"),
        _ => Err("git_failed"),
    }
}

async fn workflow(dir: &Path, sha: &str) -> BuildResult<String> {
    let tree = read(dir, &["ls-tree", "-z", sha, "--", ".github/workflows/"]).await?;
    let path = tree
        .split('\0')
        .filter_map(|entry| {
            let (meta, path) = entry.split_once('\t')?;
            let file = path.strip_prefix(".github/workflows/")?;
            (meta.starts_with("100")
                && !file.contains(['/', '\\'])
                && !file.chars().any(char::is_control)
                && (file.ends_with(".yml") || file.ends_with(".yaml")))
            .then_some((file, path))
        })
        .min_by_key(|&(file, _)| {
            (
                match file {
                    "release.yml" => 0,
                    "release.yaml" => 1,
                    _ => 2,
                },
                file,
            )
        })
        .ok_or("workflow_missing")?
        .1;
    Ok(path.to_owned())
}

pub(super) async fn inspect(
    dir: &Path,
    owner: &str,
    repo: &str,
    tag: &str,
    target: Option<&'static str>,
    operation: Operation<'_>,
) -> BuildResult<Local> {
    if !dir.join(".git").exists() {
        return Err("invalid_project");
    }
    let tag_ref = format!("refs/tags/{tag}");
    let (inside_res, origin_res, branch_res, head_res, status_res, tag_res) = tokio::join!(
        read(
            dir,
            &["rev-parse", "--is-inside-work-tree", "--show-prefix"]
        ),
        origin(dir, owner, repo),
        read(dir, &["symbolic-ref", "-q", "HEAD"]),
        read(dir, &["rev-parse", "--verify", "HEAD^{commit}"]),
        read(
            dir,
            &[
                "status",
                "--porcelain=v1",
                "--untracked-files=all",
                "--ignore-submodules=none",
            ],
        ),
        async {
            if target.is_none() {
                ensure_absent(dir, &tag_ref).await
            } else {
                Ok(())
            }
        },
    );
    if inside_res.as_deref() != Ok("true") {
        return Err("invalid_project");
    }
    match origin_res.map_err(|_| "git_failed")? {
        Origin::Absent => return Err("origin_missing"),
        Origin::Mismatch => return Err("origin_mismatch"),
        Origin::Matches => (),
    }
    let branch = branch_res.map_err(|_| "detached")?;
    if !branch.starts_with("refs/heads/") {
        return Err("detached");
    }
    let head_sha = head_res.map_err(|_| "unpushed")?;
    let short_branch = &branch["refs/heads/".len()..];
    if let Operation::Trigger {
        head,
        branch: expected,
    } = operation
    {
        if head.is_some_and(|sha| sha != head_sha)
            || (target.is_some() && (head.is_none() || expected != Some(short_branch)))
        {
            return Err("head_changed");
        }
    }
    let workflow = workflow(dir, &head_sha).await?;
    if !status_res?.is_empty() {
        return Err("dirty");
    }
    tag_res?;
    if target.is_some() {
        let source = read(
            dir,
            &["cat-file", "blob", &format!("{head_sha}:{workflow}")],
        )
        .await?;
        super::dispatch::validate(&source)?;
    }
    Ok(Local {
        build: CloudBuild {
            tag: tag.to_owned(),
            head_sha,
            workflow,
            target,
            branch: target.map(|_| short_branch.to_owned()),
            request_id: None,
        },
        branch,
    })
}

pub(super) struct Remote<'a> {
    temp: tempfile::TempDir,
    url: String,
    token: &'a str,
}

impl<'a> Remote<'a> {
    pub async fn new(url: String, token: &'a str) -> BuildResult<Self> {
        let temp = tempfile::tempdir().map_err(|_| "git_failed")?;
        if !init(temp.path(), "main").await {
            return Err("git_failed");
        }
        Ok(Self { temp, url, token })
    }

    fn authenticated(&self) -> Command {
        let mut cmd = command(self.temp.path(), true);
        cmd.env("JRS_PUSH_TOKEN", self.token)
            .env("LC_ALL", "C")
            .args(["-c", "credential.helper=", "-c", HELPER])
            .stderr(Stdio::piped());
        cmd
    }

    pub async fn ensure_tag_absent(&self, tag: &str) -> BuildResult<()> {
        let reference = format!("refs/tags/{tag}");
        let mut cmd = self.authenticated();
        cmd.args(["ls-remote", "--refs", "--", &self.url, &reference]);
        let out = run(&mut cmd).await.map_err(|_| "network")?;
        if !out.status.success() {
            return Err(if auth_error(&out) { "auth" } else { "network" });
        }
        let refs = std::str::from_utf8(&out.stdout).map_err(|_| "git_failed")?;
        for line in refs.lines() {
            let (_, name) = line.split_once('\t').ok_or("git_failed")?;
            if name == reference {
                return Err("tag_exists");
            }
        }
        Ok(())
    }

    pub async fn check(&self, local: &Local) -> BuildResult<()> {
        let tag = format!("refs/tags/{}", local.build.tag);
        let mut cmd = self.authenticated();
        cmd.args(["ls-remote", "--refs", "--", &self.url, &local.branch]);
        if local.build.target.is_none() {
            cmd.arg(&tag);
        }
        let out = run(&mut cmd).await.map_err(|_| "network")?;
        if !out.status.success() {
            return Err(if auth_error(&out) { "auth" } else { "network" });
        }
        let refs = std::str::from_utf8(&out.stdout).map_err(|_| "git_failed")?;
        let mut matches = false;
        for line in refs.lines() {
            let (sha, name) = line.split_once('\t').ok_or("git_failed")?;
            if local.build.target.is_none() && name == tag {
                return Err("tag_exists");
            }
            if name == local.branch {
                matches = sha == local.build.head_sha;
            }
        }
        if !matches {
            return Err("unpushed");
        }
        Ok(())
    }

    pub async fn publish(&self, dir: &Path, build: &CloudBuild) -> BuildResult<()> {
        // Only borrow objects. The authenticated child never opens the project's
        // config, refs or hooks. An explicit SHA also pins the push across HEAD moves.
        let objects = read(
            dir,
            &[
                "rev-parse",
                "--path-format=absolute",
                "--git-path",
                "objects",
            ],
        )
        .await?;
        if objects.contains(['\n', '\r']) {
            return Err("invalid_project");
        }
        std::fs::write(
            self.temp.path().join(".git/objects/info/alternates"),
            objects,
        )
        .map_err(|_| "git_failed")?;
        let reference = format!("refs/tags/{}", build.tag);
        let sha = &build.head_sha;
        // Lock HEAD and the new tag in one ref transaction. The tag is a
        // validated single component, and the SHA comes from rev-parse.
        let transaction = format!("verify HEAD {sha}\noption no-deref\ncreate {reference} {sha}\n");
        let mut child = local(dir)
            .args(["update-ref", "--stdin"])
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|_| "git_failed")?;
        child
            .stdin
            .take()
            .ok_or("git_failed")?
            .write_all(transaction.as_bytes())
            .await
            .map_err(|_| "git_failed")?;
        let created = timeout(Duration::from_secs(60), child.wait())
            .await
            .map_err(|_| "git_failed")?
            .map_err(|_| "git_failed")?;
        if !created.success() {
            ensure_absent(dir, &reference).await?;
            if read(dir, &["rev-parse", "--verify", "HEAD"]).await? != *sha {
                return Err("head_changed");
            }
            return Err("git_failed");
        }
        let spec = format!("{sha}:{reference}");
        let result = run(self.authenticated().args([
            "push",
            "--porcelain",
            "--no-follow-tags",
            "--no-verify",
            "--",
            &self.url,
            &spec,
        ]))
        .await;
        let outcome = result
            .map_err(|_| "push_unknown")
            .and_then(|out| classify(&out, &spec));
        // A lost acknowledgement may mean the build already started. Keep the
        // local tag in that case. Never delete a concurrently replaced ref.
        if matches!(outcome, Err("tag_exists" | "push_failed" | "auth")) {
            let deleted =
                run(local(dir).args(["update-ref", "--no-deref", "-d", &reference, sha])).await?;
            if !deleted.status.success() {
                return Err("git_failed");
            }
        }
        outcome
    }
}

fn auth_error(out: &Output) -> bool {
    let text = String::from_utf8_lossy(&out.stderr).to_ascii_lowercase();
    [
        "authentication failed",
        "could not read username",
        "repository not found",
        "returned error: 401",
        "returned error: 403",
        "permission to ",
    ]
    .iter()
    .any(|s| text.contains(s))
}

fn classify(out: &Output, spec: &str) -> BuildResult<()> {
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let mut fields = line.split('\t');
        let flag = fields.next();
        if fields.next() != Some(spec) {
            continue;
        }
        return match flag {
            Some("*") if out.status.success() => Ok(()),
            Some("=") => Err("tag_exists"),
            Some("!") if line.contains("already exists") => Err("tag_exists"),
            Some("!") if line.contains("[rejected]") || line.contains("[remote rejected]") => {
                Err("push_failed")
            }
            _ => Err("push_unknown"),
        };
    }
    if auth_error(out) {
        Err("auth")
    } else {
        Err("push_unknown")
    }
}
