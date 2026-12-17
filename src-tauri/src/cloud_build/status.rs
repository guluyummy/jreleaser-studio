//! 只查询 GitHub Actions。分页地址和前端跳转地址均由本地构造。
use crate::repo_setup::{
    github_api, map_http_error_status, percent_encode, repo_api_url, token_is_plausible,
    validate_owner_repo, HttpResponse,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};

#[cfg(test)]
mod tests;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudBuildStatus {
    status: &'static str,
    conclusion: Option<&'static str>,
    jobs: Vec<Job>,
    actions_url: String,
    releases_url: String,
}

#[derive(Serialize)]
struct Job {
    name: String,
    status: &'static str,
    conclusion: Option<&'static str>,
}

#[derive(Deserialize)]
struct State {
    status: String,
    conclusion: Option<String>,
}

impl State {
    fn normalized(&self) -> Result<(&'static str, Option<&'static str>), String> {
        match self.status.as_str() {
            "requested" | "waiting" | "pending" | "queued" => Ok(("queued", None)),
            "in_progress" => Ok(("in_progress", None)),
            "completed" => Ok((
                "completed",
                match self.conclusion.as_deref() {
                    Some("success") => Some("success"),
                    Some("cancelled") => Some("cancelled"),
                    Some("neutral" | "skipped") | None => None,
                    Some(
                        "failure" | "timed_out" | "action_required" | "stale" | "startup_failure",
                    ) => Some("failure"),
                    _ => return Err("api_failed".into()),
                },
            )),
            _ => Err("api_failed".into()),
        }
    }
}

#[derive(Deserialize)]
struct Run {
    id: u64,
    head_sha: String,
    head_branch: Option<String>,
    event: String,
    display_title: Option<String>,
    path: Option<String>,
    created_at: String,
    #[serde(flatten)]
    state: State,
}

#[derive(Deserialize)]
struct Runs {
    total_count: u64,
    workflow_runs: Vec<Run>,
}

#[derive(Deserialize)]
struct Jobs {
    total_count: u64,
    jobs: Vec<RemoteJob>,
}

#[derive(Deserialize)]
struct RemoteJob {
    name: String,
    #[serde(flatten)]
    state: State,
}

struct Query<'a> {
    owner: &'a str,
    repo: &'a str,
    sha: &'a str,
    tag: &'a str,
    workflow: Option<&'a str>,
}

impl Query<'_> {
    fn valid(&self) -> bool {
        validate_owner_repo(self.owner, self.repo)
            && [self.owner, self.repo]
                .iter()
                .all(|&s| s == s.trim() && !matches!(s, "." | ".."))
            && self.sha.len() == 40
            && self.sha.bytes().all(|b| b.is_ascii_hexdigit())
            && (1..=255).contains(&self.tag.len())
            && !self.tag.starts_with('-')
            && !self.tag.ends_with('.')
            && !self.tag.contains("..")
            && self.tag.split('/').all(|part| {
                !part.is_empty()
                    && !part.starts_with('.')
                    && !part.ends_with(".lock")
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-._+".contains(&b))
            })
            && self.workflow.is_none_or(|path| {
                path.strip_prefix(".github/workflows/").is_some_and(|file| {
                    !file.contains(['/', '\\'])
                        && !file.chars().any(char::is_control)
                        && (file.ends_with(".yml") || file.ends_with(".yaml"))
                })
            })
    }

    fn matches(&self, run: &Run, dispatch: Option<&Dispatch>) -> bool {
        let event_matches = match dispatch {
            None => run.event == "push" && run.head_branch.as_deref() == Some(self.tag),
            Some(d) => {
                run.event == "workflow_dispatch"
                    && run.head_branch.as_deref() == Some(d.branch.as_str())
                    && run.display_title.as_deref() == Some(d.title.as_str())
            }
        };
        event_matches
            && run.head_sha.eq_ignore_ascii_case(self.sha)
            && self
                .workflow
                .is_none_or(|path| run.path.as_deref() == Some(path))
    }

    fn waiting(&self) -> CloudBuildStatus {
        let base = format!(
            "https://github.com/{}/{}",
            percent_encode(self.owner),
            percent_encode(self.repo)
        );
        CloudBuildStatus {
            status: "waiting",
            conclusion: None,
            jobs: Vec::new(),
            actions_url: format!("{base}/actions"),
            releases_url: format!("{base}/releases"),
        }
    }
}

fn parse<T: DeserializeOwned>(response: HttpResponse) -> Result<T, String> {
    if response.code != 200 {
        let kind = map_http_error_status(response.code, &response.headers, &response.body);
        return Err(match kind {
            "rate_limited" => "rate_limit",
            "invalid" | "forbidden" => "auth",
            _ if response.code == 429 => "rate_limit",
            _ => "api_failed",
        }
        .into());
    }
    serde_json::from_str(&response.body).map_err(|_| "api_failed".into())
}

async fn fetch<T: DeserializeOwned>(token: &str, url: &str, page: u64) -> Result<T, String> {
    let url = format!("{url}&per_page=100&page={page}");
    parse(
        github_api(token, "GET", &url, None)
            .await
            .map_err(|_| "network")?,
    )
}

// GitHub 对带 head_sha 等过滤条件的 runs 查询最多返回 1000 条。
fn more(page: u64, count: usize, total: u64) -> bool {
    count != 0 && page * 100 < total && page < 10
}

struct Dispatch {
    branch: String,
    title: String,
}

fn dispatch_filter(
    target: Option<&str>,
    branch: Option<String>,
    request_id: Option<String>,
) -> super::BuildResult<Option<Dispatch>> {
    match (super::dispatch::target(target)?, branch, request_id) {
        (None, None, None) => Ok(None),
        (Some(target), Some(branch), Some(id))
            if !branch.is_empty()
                && !branch.chars().any(|c| c.is_control() || c == ' ')
                && (1..=128).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)) =>
        {
            Ok(Some(Dispatch {
                branch,
                title: format!("JRS {target} {id}"),
            }))
        }
        _ => Err("invalid_input"),
    }
}

#[cfg(test)]
fn select_latest(query: &Query<'_>, latest: &mut Option<Run>, runs: Vec<Run>) {
    select_run(query, None, latest, runs)
}

fn select_run(
    query: &Query<'_>,
    dispatch: Option<&Dispatch>,
    latest: &mut Option<Run>,
    runs: Vec<Run>,
) {
    for run in runs {
        // GitHub created_at 为 UTC ISO 8601，同秒按 run id 排序。
        if query.matches(&run, dispatch)
            && latest
                .as_ref()
                .is_none_or(|old| (&run.created_at, run.id) > (&old.created_at, old.id))
        {
            *latest = Some(run);
        }
    }
}

#[test]
fn dispatch_requires_exact_request_and_never_falls_back_to_push() {
    use serde_json::json;
    let q = Query {
        owner: "owner",
        repo: "repo",
        sha: "66410db62a74afcc60cbded258d0abca3969d54c",
        tag: "v1",
        workflow: Some(".github/workflows/release.yml"),
    };
    let target = Some("macos");
    let branch = Some("feature/build".to_owned());
    assert!(dispatch_filter(target, branch.clone(), None).is_err());
    assert!(dispatch_filter(None, branch.clone(), Some("abc".into())).is_err());
    let filter = dispatch_filter(target, branch.clone(), Some("abc".into())).unwrap();
    let base = json!({"event":"workflow_dispatch", "head_branch":branch,"head_sha":q.sha,"display_title":"JRS macos abc", "path":q.workflow,"id":1,"created_at":"2026-01-01T00:00:00Z","status":"queued"});
    let mut latest = None;
    for (field, other) in [
        ("event", "push"),
        ("head_sha", "different"),
        ("head_branch", "main"),
        ("display_title", "JRS macos abc-old"),
        ("display_title", "JRS windows abc"),
        ("path", ".github/workflows/other.yml"),
    ] {
        let mut unrelated = base.clone();
        unrelated[field] = json!(other);
        unrelated["id"] = json!(2);
        select_run(
            &q,
            filter.as_ref(),
            &mut latest,
            vec![serde_json::from_value(unrelated).unwrap()],
        );
        assert!(latest.is_none());
    }
    select_run(
        &q,
        filter.as_ref(),
        &mut latest,
        vec![serde_json::from_value(base).unwrap()],
    );
    assert_eq!(latest.unwrap().id, 1);
}

fn job(remote: RemoteJob, token: &str) -> Result<Job, String> {
    let (status, conclusion) = remote.state.normalized()?;
    let name = remote.name.trim();
    let safe = !name.is_empty()
        && name.len() <= 256
        && !name.contains(token)
        && !name.chars().any(char::is_control)
        && ![
            "ghp_",
            "github_pat_",
            "gho_",
            "ghu_",
            "ghs_",
            "ghr_",
            "bearer ",
        ]
        .iter()
        .any(|prefix| name.to_ascii_lowercase().contains(prefix));
    Ok(Job {
        name: if safe { name } else { "Job" }.into(),
        status,
        conclusion,
    })
}

#[tauri::command]
pub async fn get_cloud_build_status(
    owner: String,
    repo: String,
    head_sha: String,
    tag: String,
    workflow: Option<String>,
    target: Option<String>,
    branch: Option<String>,
    request_id: Option<String>,
) -> Result<CloudBuildStatus, String> {
    let dispatch = dispatch_filter(target.as_deref(), branch, request_id)?;
    let query = Query {
        owner: &owner,
        repo: &repo,
        sha: &head_sha,
        tag: &tag,
        workflow: workflow.as_deref(),
    };
    if !query.valid() {
        return Err("invalid_input".into());
    }
    let secret = crate::vault::read_secret()
        .map_err(|_| "token_missing")?
        .ok_or("token_missing")?;
    let token = secret.trim();
    if token.is_empty() {
        return Err("token_missing".into());
    }
    if !token_is_plausible(token) {
        return Err("auth".into());
    }

    let api = repo_api_url(&owner, &repo);
    let filter = match &dispatch {
        Some(d) => format!("workflow_dispatch&branch={}", percent_encode(&d.branch)),
        None => "push".into(),
    };
    let runs_url = format!(
        "{api}/actions/runs?event={filter}&head_sha={}",
        head_sha.to_ascii_lowercase()
    );
    let mut latest = None;
    for page in 1.. {
        let runs: Runs = fetch(token, &runs_url, page).await?;
        let next = more(page, runs.workflow_runs.len(), runs.total_count);
        select_run(&query, dispatch.as_ref(), &mut latest, runs.workflow_runs);
        if !next {
            break;
        }
    }
    let mut result = query.waiting();
    let Some(run) = latest else { return Ok(result) };
    (result.status, result.conclusion) = run.state.normalized()?;
    result.actions_url.push_str(&format!("/runs/{}", run.id));
    let jobs_url = format!("{api}/actions/runs/{}/jobs?filter=latest", run.id);
    for page in 1.. {
        let jobs: Jobs = fetch(token, &jobs_url, page).await?;
        let next = more(page, jobs.jobs.len(), jobs.total_count);
        for remote in jobs.jobs {
            result.jobs.push(job(remote, token)?);
        }
        if !next {
            break;
        }
    }
    Ok(result)
}
