use super::*;
use serde_json::Value;

#[cfg(test)]
mod tests;

pub(super) struct Target<'a> {
    dir: &'a Path,
    owner: &'a str,
    repo: &'a str,
    api: String,
    push_url: String,
    #[cfg(test)]
    responses: Option<std::sync::Mutex<std::collections::VecDeque<(String, HttpResponse)>>>,
}

impl ApiError {
    fn status(status: &str) -> Self {
        Self {
            status: status.into(),
            http_code: None,
        }
    }
}

impl HttpResponse {
    fn json(&self) -> Result<Value, ApiError> {
        serde_json::from_str(&self.body).map_err(|_| ApiError::from_response(self))
    }
}

#[derive(Default)]
struct Remote {
    exists: Option<bool>,
    branch: Option<String>,
    empty: Option<bool>,
}

impl<'a> Target<'a> {
    pub(super) fn new(dir: &'a Path, owner: &'a str, repo: &'a str) -> Self {
        Self {
            dir,
            owner,
            repo,
            api: repo_api_url(owner, repo),
            push_url: remote_https_url(owner, repo),
            #[cfg(test)]
            responses: Default::default(),
        }
    }

    async fn request(
        &self,
        token: &str,
        url: &str,
        body: Option<&str>,
    ) -> Result<HttpResponse, ApiError> {
        let method = if body.is_some() { "POST" } else { "GET" };
        #[cfg(test)]
        if let Some(responses) = &self.responses {
            let (expected, response) = responses
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected API call");
            assert_eq!(format!("{method} {url}"), expected);
            return Ok(response);
        }
        github_api(token, method, url, body)
            .await
            .map_err(|_| ApiError::network())
    }

    async fn create(&self, token: &str, public: bool) -> Result<HttpResponse, ApiError> {
        let user = self
            .request(token, "https://api.github.com/user", None)
            .await?;
        if user.code != 200 {
            return Err(ApiError::from_response(&user));
        }
        let json = user.json()?;
        let login = json["login"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ApiError::from_response(&user))?;
        let body = serde_json::json!({"name": self.repo, "private": !public, "auto_init": false})
            .to_string();
        let response = self
            .request(token, &create_repo_endpoint(self.owner, login), Some(&body))
            .await?;
        if response.code != 201 {
            return Err(ApiError::from_response(&response));
        }
        Ok(response)
    }

    // A missing default branch or size=0 alone says nothing about other refs.
    // Require both empty ref lists and GitHub's explicit empty-repository conflict.
    async fn is_empty(&self, token: &str) -> Result<bool, ApiError> {
        for resource in ["branches", "tags"] {
            let response = self
                .request(token, &format!("{}/{resource}?per_page=1", self.api), None)
                .await?;
            if response.code != 200 {
                return Err(ApiError::from_response(&response));
            }
            match response.json()?.as_array() {
                Some(items) if items.is_empty() => (),
                Some(_) => return Ok(false),
                None => return Err(ApiError::from_response(&response)),
            }
        }
        let commits = self
            .request(token, &format!("{}/commits?per_page=1", self.api), None)
            .await?;
        match commits.code {
            409 if commits.json()?["message"].as_str().is_some_and(|s| {
                s.trim_end_matches('.')
                    .eq_ignore_ascii_case("Git Repository is empty")
            }) =>
            {
                Ok(true)
            }
            200 if commits.json()?.as_array().is_some_and(|a| !a.is_empty()) => Ok(false),
            _ => Err(ApiError::from_response(&commits)),
        }
    }

    async fn inspect(
        &self,
        token: &str,
        metadata: HttpResponse,
        remote: &mut Remote,
    ) -> Result<(), ApiError> {
        if metadata.code == 404 {
            remote.exists = Some(false);
            return Ok(());
        }
        if !matches!(metadata.code, 200 | 201) {
            return Err(ApiError::from_response(&metadata));
        }
        remote.exists = Some(true);
        let json = metadata.json()?;
        remote.branch = match json.get("default_branch") {
            Some(Value::String(name))
                if !name.is_empty()
                    && !name.starts_with('-')
                    && !matches!(name.as_str(), "." | "..") =>
            {
                Some(name.clone())
            }
            Some(Value::Null) => None,
            _ => return Err(ApiError::from_response(&metadata)),
        };
        if let Some(name) = &remote.branch {
            let url = format!("{}/branches/{}", self.api, percent_encode(name));
            let branch = self.request(token, &url, None).await?;
            match branch.code {
                200 if branch.json()?["name"].as_str() == Some(name) => {
                    remote.empty = Some(false);
                    return Ok(());
                }
                404 => (),
                _ => return Err(ApiError::from_response(&branch)),
            }
        }
        remote.empty = Some(self.is_empty(token).await?);
        if remote.empty == Some(false) {
            return Err(ApiError::status("branch_missing"));
        }
        Ok(())
    }

    pub(super) async fn check(
        &self,
        read: impl FnOnce() -> Result<Option<String>, String>,
    ) -> CheckResult {
        let mut result = CheckResult {
            status: "ok".into(),
            has_git: !self.dir.as_os_str().is_empty() && self.dir.join(".git").exists(),
            has_origin: false,
            repo_exists: None,
            default_branch: None,
            empty: None,
            ready: false,
            http_code: None,
        };
        let mut remote = Remote::default();
        let outcome = async {
            let valid = validate_owner_repo(self.owner, self.repo);
            if result.has_git {
                let origin = git::origin(self.dir, self.owner, self.repo)
                    .await
                    .map_err(|_| ApiError::status("git_failed"))?;
                result.has_origin = origin != Origin::Absent;
                if valid && origin == Origin::Mismatch {
                    return Err(ApiError::status("origin_mismatch"));
                }
            }
            let token = read()
                .map_err(|_| ApiError::network())?
                .ok_or_else(|| ApiError::status("no_token"))?;
            let token = token.trim();
            if !token_is_plausible(token) {
                return Err(ApiError::status("invalid"));
            }
            if valid {
                let metadata = self.request(token, &self.api, None).await?;
                self.inspect(token, metadata, &mut remote).await?;
            }
            Ok(())
        }
        .await;
        if let Err(error) = outcome {
            result.status = error.status;
            result.http_code = error.http_code;
        } else {
            result.ready = result.has_git
                && result.has_origin
                && remote.exists == Some(true)
                && remote.empty == Some(false);
        }
        result.repo_exists = remote.exists;
        result.default_branch = remote.branch;
        result.empty = remote.empty;
        result
    }

    pub(super) async fn ensure(
        &self,
        public: bool,
        read: impl FnOnce() -> Result<Option<String>, String>,
        emit: impl Fn(&str, &str),
    ) -> Result<EnsureResult, String> {
        self.ensure_inner(public, read, emit, true).await
    }

    /// 云端一键新建空白仓库：与 `ensure` 共用建库 / init / origin 逻辑，
    /// 但 `push_empty=false` 使空根推送分支永不执行——绝不推空根提交，
    /// 也绝不推任何本地提交（后续 `upload_code` 不会因此误判远端领先）。
    pub(crate) async fn create_blank_repo(
        &self,
        public: bool,
        read: impl FnOnce() -> Result<Option<String>, String>,
    ) -> Result<EnsureResult, String> {
        self.ensure_inner(public, read, |_, _| {}, false).await
    }

    async fn ensure_inner(
        &self,
        public: bool,
        read: impl FnOnce() -> Result<Option<String>, String>,
        emit: impl Fn(&str, &str),
        push_empty: bool,
    ) -> Result<EnsureResult, String> {
        let mut result = ensure_result("ok", false, false, false, false, None);
        let mut step = "repo";
        let mut vault_error = None;
        let outcome = async {
            if !validate_owner_repo(self.owner, self.repo) {
                return Err(ApiError::status("invalid"));
            }
            step = "git";
            if !self.dir.is_dir() {
                return Err(ApiError::status("git_failed"));
            }
            step = "origin";
            if self.origin().await? == Origin::Mismatch {
                return Err(ApiError::status("origin_mismatch"));
            }
            step = "repo";
            let token = read()
                .map_err(|err| {
                    vault_error = Some(err);
                    ApiError::network()
                })?
                .ok_or_else(|| ApiError::status("no_token"))?;
            let token = token.trim();
            if !token_is_plausible(token) {
                return Err(ApiError::status("invalid"));
            }
            emit(step, "running");
            let mut metadata = self.request(token, &self.api, None).await?;
            if metadata.code == 404 {
                metadata = self.create(token, public).await?;
                result.repo_created = true;
            } else if metadata.code != 200 {
                return Err(ApiError::from_response(&metadata));
            }
            emit(
                step,
                if result.repo_created {
                    "done"
                } else {
                    "skipped"
                },
            );

            step = "branch";
            let mut remote = Remote::default();
            self.inspect(token, metadata, &mut remote).await?;
            let branch = remote.branch.as_deref().unwrap_or("main");
            step = "git";
            emit(step, "running");
            if !self.dir.join(".git").exists() {
                if !git::init(self.dir, branch).await {
                    return Err(ApiError::status("git_failed"));
                }
                result.git_initialized = true;
            }
            emit(
                step,
                if result.git_initialized {
                    "done"
                } else {
                    "skipped"
                },
            );
            step = "origin";
            emit(step, "running");
            if self.origin().await? == Origin::Absent {
                if !git::add_origin(self.dir, &remote_https_url(self.owner, self.repo)).await {
                    return Err(ApiError::status("git_failed"));
                }
                result.origin_added = true;
            }
            if self.origin().await? != Origin::Matches {
                return Err(ApiError::status("origin_mismatch"));
            }
            emit(
                step,
                if result.origin_added {
                    "done"
                } else {
                    "skipped"
                },
            );
            step = "branch";
            emit(step, "running");
            // 云端空白建库（push_empty=false）跳过此步：只建远程空白仓 +
            // 关联 origin，不推空根（否则后续 upload_code 会误判远端领先）。
            if push_empty && remote.empty == Some(true) {
                result.initial_commit_pushed = git::push_empty_root(&self.push_url, branch, token)
                    .await
                    .map_err(ApiError::status)?;
            }
            emit(
                step,
                if result.initial_commit_pushed {
                    "done"
                } else {
                    "skipped"
                },
            );
            Ok(())
        }
        .await;
        if let Some(err) = vault_error {
            return Err(err);
        }
        if let Err(err) = outcome {
            emit(step, "failed");
            result.status = err.status;
            result.http_code = err.http_code;
        }
        Ok(result)
    }

    async fn origin(&self) -> Result<Origin, ApiError> {
        git::origin(self.dir, self.owner, self.repo)
            .await
            .map_err(|_| ApiError::status("git_failed"))
    }
}
