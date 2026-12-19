use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::Mutex;

mod rollback;
#[cfg(test)]
mod tests;

#[derive(Debug, Serialize)]
pub struct Error {
    code: &'static str,
    stash: Option<String>,
}

type Result<T> = std::result::Result<T, Error>;
fn error(code: &'static str) -> Error {
    Error { code, stash: None }
}

#[derive(Debug, Serialize)]
pub struct Graph {
    head: Option<String>,
    branch: Option<String>,
    dirty: bool,
    commits: Vec<Commit>,
}

#[derive(Debug, Serialize)]
struct Commit {
    hash: String,
    parents: Vec<String>,
    branches: Vec<String>,
    tags: Vec<String>,
    author: String,
    date: i64,
    message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    path: String,
    status: String,
    old_path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Rollback {
    head: String,
    stash: Option<String>,
}

struct Repo(PathBuf);

impl Repo {
    fn open(dir: &Path) -> Result<Self> {
        let repo = Self(dir.canonicalize().map_err(|_| error("not_repo"))?);
        let out = repo.run(&["rev-parse", "--show-toplevel"])?;
        if !out.status.success()
            || Path::new(text(&out.stdout).trim_end_matches(['\r', '\n']))
                .canonicalize()
                .ok()
                .as_ref()
                != Some(&repo.0)
        {
            return Err(error("not_repo"));
        }
        Ok(repo)
    }

    fn run(&self, args: &[&str]) -> Result<Output> {
        static GIT_ENV_KEYS: std::sync::OnceLock<Vec<std::ffi::OsString>> =
            std::sync::OnceLock::new();
        let git_env_keys = GIT_ENV_KEYS.get_or_init(|| {
            std::env::vars_os()
                .filter_map(|(key, _)| {
                    key.to_string_lossy()
                        .to_ascii_uppercase()
                        .starts_with("GIT_")
                        .then_some(key)
                })
                .collect()
        });
        let mut cmd = Command::new("git");
        for key in git_env_keys {
            cmd.env_remove(key);
        }
        cmd.current_dir(&self.0)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_ALLOW_PROTOCOL", "")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "submodule.recurse=false",
                "-c",
                "commit.gpgSign=false",
            ])
            .args(args)
            .output()
            .map_err(|e| {
                error(if e.kind() == std::io::ErrorKind::NotFound {
                    "git_missing"
                } else {
                    "git_failed"
                })
            })
    }

    fn git(&self, args: &[&str]) -> Result<String> {
        let out = self.run(args)?;
        if !out.status.success() {
            return Err(error("git_failed"));
        }
        Ok(text(&out.stdout).trim_end_matches(['\r', '\n']).to_owned())
    }

    fn optional(&self, args: &[&str]) -> Result<Option<String>> {
        let out = self.run(args)?;
        match out.status.code() {
            Some(0) => Ok(Some(text(&out.stdout).trim_end().to_owned())),
            Some(1) => Ok(None),
            _ => Err(error("git_failed")),
        }
    }

    fn head(&self) -> Result<Option<String>> {
        self.optional(&["rev-parse", "--verify", "--quiet", "HEAD"])
    }

    fn branch(&self) -> Result<Option<String>> {
        self.optional(&["symbolic-ref", "-q", "HEAD"])?
            .map(|name| {
                name.strip_prefix("refs/heads/")
                    .map(str::to_owned)
                    .ok_or_else(|| error("detached"))
            })
            .transpose()
    }

    fn dirty(&self) -> Result<bool> {
        Ok(!self
            .git(&[
                "status",
                "--porcelain=v1",
                "-z",
                "-uall",
                "--ignore-submodules=none",
            ])?
            .is_empty())
    }

    fn validate(&self, hash: &str) -> Result<()> {
        if !matches!(hash.len(), 40 | 64)
            || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            || self.git(&["cat-file", "-t", hash]).as_deref().ok() != Some("commit")
            || self.git(&["rev-parse", "--verify", hash])? != hash
        {
            return Err(error("invalid_commit"));
        }
        Ok(())
    }

    fn graph(&self, limit: usize) -> Result<Graph> {
        let count = format!("--max-count={}", limit.clamp(1, 2000));
        let (head_and_log, branch, dirty, refs) = std::thread::scope(|s| {
            let head_log_handle = s.spawn(|| -> Result<(Option<String>, String)> {
                let head = self.head()?;
                // Enumerate only visible refs. --all would also traverse stash parents.
                let mut args = vec![
                    "log",
                    "--no-show-signature",
                    "--topo-order",
                    "-z",
                    "--format=%H%x00%P%x00%an%x00%at%x00%s",
                    &count,
                    "--branches",
                    "--remotes",
                    "--tags",
                ];
                if head.is_some() {
                    args.push("HEAD");
                }
                let log = self.git(&args)?;
                Ok((head, log))
            });
            let branch_handle = s.spawn(|| self.branch());
            let dirty_handle = s.spawn(|| self.dirty());
            let refs_handle = s.spawn(|| {
                self.git(&[
                    "for-each-ref",
                    "--format=%(objectname) %(*objectname) %(refname)",
                    "refs/heads",
                    "refs/remotes",
                    "refs/tags",
                ])
            });
            (
                head_log_handle
                    .join()
                    .unwrap_or_else(|_| Err(error("git_failed"))),
                branch_handle
                    .join()
                    .unwrap_or_else(|_| Err(error("git_failed"))),
                dirty_handle
                    .join()
                    .unwrap_or_else(|_| Err(error("git_failed"))),
                refs_handle
                    .join()
                    .unwrap_or_else(|_| Err(error("git_failed"))),
            )
        });
        let (head, log) = head_and_log?;
        let branch = branch?;
        let dirty = dirty?;
        let refs = refs?;
        let mut labels = HashMap::<&str, (Vec<String>, Vec<String>)>::new();
        for line in refs.lines() {
            let mut fields = line.split(' ');
            let (Some(id), Some(peeled), Some(name)) =
                (fields.next(), fields.next(), fields.next())
            else {
                return Err(error("git_failed"));
            };
            let (branches, tags) = labels
                .entry(if peeled.is_empty() { id } else { peeled })
                .or_default();
            if let Some(tag) = name.strip_prefix("refs/tags/") {
                tags.push(tag.to_owned());
            } else if let Some(label) = name
                .strip_prefix("refs/heads/")
                .or_else(|| name.strip_prefix("refs/remotes/"))
            {
                branches.push(label.to_owned());
            }
        }
        let mut fields = log.split_terminator('\0');
        let mut commits = Vec::new();
        while let Some(hash) = fields.next() {
            let (branches, tags) = labels.remove(hash).unwrap_or_default();
            commits.push(Commit {
                hash: hash.to_owned(),
                branches,
                tags,
                parents: field(&mut fields)?
                    .split_whitespace()
                    .map(str::to_owned)
                    .collect(),
                author: field(&mut fields)?,
                date: field(&mut fields)?
                    .parse()
                    .map_err(|_| error("git_failed"))?,
                message: field(&mut fields)?,
            });
        }
        Ok(Graph {
            head,
            branch,
            dirty,
            commits,
        })
    }

    fn files(&self, hash: &str) -> Result<Vec<Change>> {
        if !matches!(hash.len(), 40 | 64) || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(error("invalid_commit"));
        }
        let (kind, verified, diff) = std::thread::scope(|s| {
            let kind_h = s.spawn(|| self.git(&["cat-file", "-t", hash]));
            let verify_h = s.spawn(|| self.git(&["rev-parse", "--verify", hash]));
            let diff_h = s.spawn(|| {
                self.git(&[
                    "log",
                    "-1",
                    "--no-show-signature",
                    "-m",
                    "--first-parent",
                    "-M",
                    "--format=",
                    "--name-status",
                    "-z",
                    hash,
                    "--",
                ])
            });
            (
                kind_h.join().unwrap_or_else(|_| Err(error("git_failed"))),
                verify_h.join().unwrap_or_else(|_| Err(error("git_failed"))),
                diff_h.join().unwrap_or_else(|_| Err(error("git_failed"))),
            )
        });
        if kind.as_deref().ok() != Some("commit") || verified.as_deref().ok() != Some(hash) {
            return Err(error("invalid_commit"));
        }
        let diff = diff?;
        let mut fields = diff.split_terminator('\0');
        let mut changes = Vec::new();
        while let Some(status) = fields.next() {
            let old_path = if status.starts_with(['R', 'C']) {
                Some(field(&mut fields)?)
            } else {
                None
            };
            changes.push(Change {
                status: status[..1].to_owned(),
                path: field(&mut fields)?,
                old_path,
            });
        }
        Ok(changes)
    }
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}
fn field<'a>(fields: &mut impl Iterator<Item = &'a str>) -> Result<String> {
    fields
        .next()
        .map(str::to_owned)
        .ok_or_else(|| error("git_failed"))
}

async fn local<T: Send + 'static>(
    dir: String,
    action: impl FnOnce(Repo) -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || action(Repo::open(Path::new(&dir))?))
        .await
        .map_err(|_| error("git_failed"))?
}

#[tauri::command]
pub async fn get_git_graph(project_dir: String, limit: Option<usize>) -> Result<Graph> {
    local(project_dir, move |repo| repo.graph(limit.unwrap_or(200))).await
}

#[tauri::command]
pub async fn get_commit_files(project_dir: String, hash: String) -> Result<Vec<Change>> {
    local(project_dir, move |repo| repo.files(&hash)).await
}

#[tauri::command]
pub async fn rollback_to_commit(
    project_dir: String,
    hash: String,
    mode: String,
    auto_stash: bool,
    expected_head: Option<String>,
    expected_branch: Option<String>,
) -> Result<Rollback> {
    static LOCK: Mutex<()> = Mutex::new(());
    local(project_dir, move |repo| {
        let _guard = LOCK.try_lock().map_err(|_| error("busy"))?;
        repo.rollback(
            &hash,
            &mode,
            auto_stash,
            expected_head.as_deref(),
            expected_branch.as_deref(),
        )
    })
    .await
}
