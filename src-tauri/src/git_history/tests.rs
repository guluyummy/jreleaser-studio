use super::*;
use std::fs;
use std::ops::Deref;

struct Temp(Repo);
impl Deref for Temp {
    type Target = Repo;
    fn deref(&self) -> &Repo {
        &self.0
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0 .0);
    }
}
impl Temp {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!(
            "jrs-history-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir(&dir).unwrap();
        let repo = Self(Repo(dir.canonicalize().unwrap()));
        repo.exec(&["init", "-b", "main"]);
        repo.exec(&["config", "user.name", "Local Tester"]);
        repo.exec(&["config", "user.email", "test@example.invalid"]);
        repo.exec(&["config", "tag.gpgSign", "false"]);
        repo
    }
    fn exec(&self, args: &[&str]) -> String {
        self.git(args).unwrap_or_else(|e| panic!("{args:?}: {e:?}"))
    }
    fn write(&self, path: &str, value: &str) {
        fs::write(self.0 .0.join(path), value).unwrap();
    }
    fn commit(&self, path: &str, value: &str) -> String {
        self.write(path, value);
        self.exec(&["add", "--", path]);
        self.exec(&["commit", "-m", value]);
        self.exec(&["rev-parse", "HEAD"])
    }
    fn pair(&self) -> (String, String) {
        (self.commit("file", "first"), self.commit("file", "second"))
    }
}

#[test]
fn graph_merge_labels_and_first_parent_files() {
    let repo = Temp::new();
    assert!(Repo::open(&repo.0 .0).is_ok());
    let empty = repo.graph(20).unwrap();
    assert!(empty.head.is_none() && empty.commits.is_empty());
    let root = repo.commit("base", "初始");
    repo.exec(&["tag", "-a", "v1", "-m", "version"]);
    repo.exec(&["checkout", "-b", "feature"]);
    let feature = repo.commit("feature", "feature");
    repo.exec(&["update-ref", "refs/remotes/origin/feature", &feature]);
    repo.exec(&["checkout", "main"]);
    let main = repo.commit("other", "other");
    repo.exec(&["merge", "--no-ff", "feature", "-m", "合并"]);
    let merge = repo.exec(&["rev-parse", "HEAD"]);
    repo.write("other", "temporary");
    repo.exec(&["stash", "push"]);
    let graph = repo.graph(20).unwrap();
    assert_eq!(graph.head.as_ref(), Some(&merge));
    assert_eq!(graph.branch.as_deref(), Some("main"));
    assert!(!graph.dirty);
    assert_eq!(graph.commits.len(), 4);
    let first = &graph.commits[0];
    assert_eq!(first.parents, [main, feature.clone()]);
    assert_eq!(first.message, "合并");
    assert_eq!(first.author, "Local Tester");
    assert!(first.date > 0);
    assert_eq!(
        graph
            .commits
            .iter()
            .find(|c| c.hash == feature)
            .unwrap()
            .branches,
        ["feature", "origin/feature"]
    );
    assert_eq!(graph.commits.last().unwrap().tags, ["v1"]);
    assert_eq!(repo.graph(1).unwrap().commits.len(), 1);
    assert_eq!(repo.files(&root).unwrap()[0].status, "A");
    let diff = repo.files(&merge).unwrap();
    assert_eq!(diff.len(), 1);
    assert_eq!(diff[0].path, "feature");
    let restored = repo
        .rollback(&root, "safe", false, Some(&merge), Some("main"))
        .unwrap();
    assert_ne!(restored.head, root);
    assert_eq!(repo.exec(&["show", "-s", "--format=%P", "HEAD"]), merge);
    assert_eq!(
        repo.exec(&["rev-parse", "HEAD^{tree}"]),
        repo.exec(&["rev-parse", &format!("{root}^{{tree}}")])
    );
    assert!(!repo.dirty().unwrap());
}

#[test]
fn rename_preserves_original_path() {
    let repo = Temp::new();
    repo.commit("旧 文件", "same");
    repo.exec(&["mv", "旧 文件", "新 文件"]);
    repo.exec(&["commit", "-m", "rename"]);
    let diff = repo.files(&repo.exec(&["rev-parse", "HEAD"])).unwrap();
    assert_eq!(diff[0].status, "R");
    assert_eq!(diff[0].old_path.as_deref(), Some("旧 文件"));
    assert_eq!(diff[0].path, "新 文件");
}

#[test]
fn dirty_guard_and_hard_reset_preserve_staged_unstaged_and_untracked_in_stash() {
    let repo = Temp::new();
    let (root, head) = repo.pair();
    repo.write("new", "untracked");
    assert_eq!(
        repo.rollback(&root, "hard", false, None, None)
            .unwrap_err()
            .code,
        "dirty"
    );
    repo.write("file", "staged");
    repo.exec(&["add", "file"]);
    repo.write("file", "unstaged");
    assert!(repo.graph(10).unwrap().dirty);
    assert_eq!(
        repo.rollback(&root, "safe", false, None, None)
            .unwrap_err()
            .code,
        "dirty"
    );
    assert_eq!(repo.head().unwrap().unwrap(), head);
    assert!(repo.stash_id().unwrap().is_none());
    let result = repo
        .rollback(&root, "hard", true, Some(&head), Some("main"))
        .unwrap();
    assert_eq!(result.head, root);
    assert_eq!(result.stash, repo.stash_id().unwrap());
    assert_eq!(repo.exec(&["show", "stash^2:file"]), "staged");
    assert_eq!(repo.exec(&["show", "stash:file"]), "unstaged");
    assert_eq!(repo.exec(&["show", "stash^3:new"]), "untracked");
    assert_eq!(fs::read_to_string(repo.0 .0.join("file")).unwrap(), "first");
    assert!(!repo.dirty().unwrap());
}

#[test]
fn ignored_file_in_target_directory_is_protected() {
    let repo = Temp::new();
    let root = repo.commit("cache", "old");
    repo.exec(&["rm", "cache"]);
    repo.commit(".gitignore", "cache/\n");
    fs::create_dir(repo.0 .0.join("cache")).unwrap();
    repo.write("cache/local", "private");
    for mode in ["safe", "hard"] {
        assert_eq!(
            repo.rollback(&root, mode, true, None, None)
                .unwrap_err()
                .code,
            "ignored_conflict"
        );
    }
    assert_eq!(
        fs::read_to_string(repo.0 .0.join("cache/local")).unwrap(),
        "private"
    );
}

#[test]
fn stale_state_conflict_detached_and_invalid_input_are_rejected() {
    let repo = Temp::new();
    let (root, head) = repo.pair();
    fs::create_dir(repo.0 .0.join("sub")).unwrap();
    assert!(Repo::open(&repo.0 .0.join("sub")).is_err());
    assert_eq!(repo.files("--all").unwrap_err().code, "invalid_commit");
    assert!(repo.rollback(&root, "other", false, None, None).is_err());
    assert_eq!(
        repo.rollback(&root, "hard", true, Some(&root), None)
            .unwrap_err()
            .code,
        "changed"
    );
    assert_eq!(
        repo.rollback(&root, "safe", true, None, Some("other"))
            .unwrap_err()
            .code,
        "changed"
    );
    repo.write(".git/MERGE_HEAD", &root);
    assert_eq!(
        repo.rollback(&root, "hard", true, None, None)
            .unwrap_err()
            .code,
        "conflict"
    );
    fs::remove_file(repo.0 .0.join(".git/MERGE_HEAD")).unwrap();
    repo.exec(&["checkout", "--detach"]);
    assert_eq!(
        repo.rollback(&root, "hard", true, None, None)
            .unwrap_err()
            .code,
        "detached"
    );
    assert_eq!(repo.head().unwrap().unwrap(), head);
}

#[test]
fn failure_after_backup_reports_new_stash() {
    let repo = Temp::new();
    let (root, _) = repo.pair();
    repo.write("file", "work");
    repo.write(".git/refs/heads/main.lock", "locked");
    let err = repo.rollback(&root, "safe", true, None, None).unwrap_err();
    assert!(err.stash.is_some());
    assert_eq!(err.stash, repo.stash_id().unwrap());
    assert_eq!(repo.exec(&["show", "stash:file"]), "work");
}
