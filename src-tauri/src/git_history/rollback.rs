use super::{error, Repo, Result, Rollback};
use std::collections::BTreeSet;
use std::path::Path;

impl Repo {
    fn check_state(&self, head: &str, branch: &str) -> Result<()> {
        if self.head()?.as_deref() != Some(head) || self.branch()?.as_deref() != Some(branch) {
            return Err(error("changed"));
        }
        let dir = self.git(&["rev-parse", "--absolute-git-dir"])?;
        for marker in [
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "REBASE_HEAD",
            "rebase-merge",
            "rebase-apply",
            "sequencer",
            "BISECT_START",
            "index.lock",
        ] {
            if Path::new(&dir)
                .join(marker)
                .try_exists()
                .map_err(|_| error("git_failed"))?
            {
                return Err(error("conflict"));
            }
        }
        // Changes hidden by assume-unchanged / skip-worktree cannot be reliably stashed.
        if self
            .git(&["ls-files", "-v", "-z"])?
            .split_terminator('\0')
            .any(|s| !s.starts_with("H "))
        {
            return Err(error("conflict"));
        }
        Ok(())
    }

    fn protect_ignored(&self, hash: &str) -> Result<()> {
        // stash -u excludes ignored files. Check both file/directory collision directions.
        let ignored = self.git(&[
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "-z",
        ])?;
        if ignored.is_empty() {
            return Ok(());
        }
        let paths: BTreeSet<_> = ignored
            .split_terminator('\0')
            .map(|p| p.trim_end_matches('/').to_lowercase())
            .collect();
        let tree = self.git(&["ls-tree", "-r", "--name-only", "-z", hash])?;
        for name in tree.split_terminator('\0') {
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
                return Err(error("ignored_conflict"));
            }
        }
        Ok(())
    }

    pub(super) fn stash_id(&self) -> Result<Option<String>> {
        self.optional(&["rev-parse", "--verify", "--quiet", "refs/stash"])
    }

    pub(super) fn rollback(
        &self,
        hash: &str,
        mode: &str,
        auto_stash: bool,
        expected_head: Option<&str>,
        expected_branch: Option<&str>,
    ) -> Result<Rollback> {
        if !matches!(mode, "safe" | "hard") {
            return Err(error("rollback_failed"));
        }
        let head = self.head()?.ok_or_else(|| error("empty"))?;
        let branch = self.branch()?.ok_or_else(|| error("detached"))?;
        if expected_head.is_some_and(|h| h != head) || expected_branch.is_some_and(|b| b != branch)
        {
            return Err(error("changed"));
        }
        self.validate(hash)?;
        self.check_state(&head, &branch)?;
        let dirty = self.dirty()?;
        if dirty && !auto_stash {
            return Err(error("dirty"));
        }
        self.protect_ignored(hash)?;
        if dirty {
            self.protect_ignored(&head)?;
        }
        if dirty || mode == "safe" {
            for ident in ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"] {
                self.git(&["var", ident]).map_err(|_| error("identity"))?;
            }
        }
        let mut stash = None;
        let result = (|| {
            if dirty {
                let before = self.stash_id()?;
                self.check_state(&head, &branch)?;
                let saved = self.git(&[
                    "stash",
                    "push",
                    "-u",
                    "-m",
                    "JReleaser Studio before rollback",
                ]);
                stash = self.stash_id()?.filter(|id| Some(id) != before.as_ref());
                if saved.is_err() || stash.is_none() || self.dirty()? {
                    return Err(error("stash_failed"));
                }
            }
            // A single new child of HEAD reproduces the exact target tree across merges.
            let target = if mode == "safe" {
                let tree = self.git(&["rev-parse", &format!("{hash}^{{tree}}")])?;
                self.git(&[
                    "commit-tree",
                    &tree,
                    "-p",
                    &head,
                    "-m",
                    &format!("Restore version {hash}"),
                ])
                .map_err(|_| error("rollback_failed"))?
            } else {
                hash.to_owned()
            };
            self.protect_ignored(hash)?;
            self.check_state(&head, &branch)?;
            if self.dirty()? {
                return Err(error("dirty"));
            }
            let flag = if mode == "hard" { "--hard" } else { "--keep" };
            self.git(&["reset", flag, &target, "--"])
                .map_err(|_| error("rollback_failed"))?;
            self.check_state(&target, &branch)?;
            Ok(target)
        })();
        match result {
            Ok(head) => Ok(Rollback { head, stash }),
            Err(mut err) => {
                err.stash = stash;
                Err(err)
            }
        }
    }
}
