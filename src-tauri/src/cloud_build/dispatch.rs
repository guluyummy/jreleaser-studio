use super::{BuildResult, CloudBuild};
use crate::repo_setup::{github_api, percent_encode, repo_api_url};
use std::{collections::hash_map::RandomState, hash::BuildHasher};

pub(super) fn target(value: Option<&str>) -> BuildResult<Option<&'static str>> {
    match value {
        None | Some("all") => Ok(None),
        Some("windows") => Ok(Some("windows")),
        Some("macos") => Ok(Some("macos")),
        _ => Err("invalid_input"),
    }
}

/// 去除单引号字面量之外的 ASCII 空白，允许自定义工作流调整运算符空格与括号排版，
/// 同时严格保留原始布尔逻辑契约。
fn normalize_expr(expr: &str) -> String {
    let mut out = String::with_capacity(expr.len());
    let mut in_single = false;
    for ch in expr.chars() {
        if ch == '\'' {
            in_single = !in_single;
            out.push(ch);
        } else if in_single || !ch.is_ascii_whitespace() {
            out.push(ch);
        }
    }
    out
}

// Recognize the generated block-style workflow contract. Fail closed on older
// workflows, including ones with dispatch inputs but an unconditional matrix.
pub(super) fn validate(source: &str) -> BuildResult<()> {
    let mut parents = Vec::<(usize, &str)>::new();
    let mut inputs = [false; 4];
    let mut title = false;
    let mut platforms = [false; 2];
    for line in source.trim_start_matches('\u{feff}').lines() {
        let text = line.trim_start();
        if text.is_empty() || text.starts_with('#') {
            continue;
        }
        let indent = line.len() - text.len();
        while parents.last().is_some_and(|(depth, _)| *depth >= indent) {
            parents.pop();
        }
        let Some((key, value)) = text.split_once(':') else {
            continue;
        };
        let key = key.trim_matches(['\'', '"']);
        let value = value.split(" #").next().unwrap_or_default().trim();
        match (parents.as_slice(), key) {
            ([], "run-name") => {
                title = value == "JRS ${{ inputs.target }} ${{ inputs.request_id }}"
                    || value.starts_with("${{ inputs.request_id && format('JRS {0} {1}', inputs.target, inputs.request_id) || ");
            }
            ([(_, "on"), (_, "workflow_dispatch"), (_, "inputs")], name) => {
                if let Some(index) = ["target", "version", "request_id", "expected_sha"]
                    .iter()
                    .position(|&n| n == name)
                {
                    inputs[index] = true;
                }
            }
            ([(_, "jobs"), (_, job)], "if") => {
                for (index, platform) in ["windows", "macos"].iter().enumerate() {
                    if job == platform {
                        let expected = format!(
                            "(github.event_name=='push'||inputs.target=='all'||inputs.target=='{platform}')&&(!inputs.expected_sha||inputs.expected_sha==github.sha)"
                        );
                        platforms[index] = normalize_expr(value) == expected;
                    }
                }
            }
            _ => (),
        }
        if value.is_empty() || value.starts_with('#') {
            parents.push((indent, key));
        }
    }
    if title && inputs == [true; 4] && platforms == [true; 2] {
        Ok(())
    } else {
        Err("dispatch_unsupported")
    }
}

pub(super) struct Request {
    pub id: String,
    pub url: String,
    pub body: String,
}

impl Request {
    pub fn new(owner: &str, repo: &str, build: &CloudBuild, target: &str) -> Self {
        let random = RandomState::new();
        let id = format!("{:016x}{:016x}", random.hash_one(0), random.hash_one(1));
        let file = build.workflow.rsplit('/').next().unwrap_or_default();
        let url = format!(
            "{}/actions/workflows/{}/dispatches",
            repo_api_url(owner, repo),
            percent_encode(file)
        );
        let body = serde_json::json!({
            "ref": build.branch,
            "inputs": {"target": target, "version": build.tag, "request_id": id, "expected_sha": build.head_sha}
        })
        .to_string();
        Self { id, url, body }
    }

    pub async fn send(&self, token: &str) -> BuildResult<()> {
        let response = github_api(token, "POST", &self.url, Some(&self.body))
            .await
            .map_err(|_| "dispatch_failed")?;
        classify(response.code)
    }
}

pub(super) fn classify(code: u16) -> BuildResult<()> {
    match code {
        200..=299 => Ok(()),
        401 | 403 => Err("auth"),
        404 | 422 => Err("dispatch_unsupported"),
        _ => Err("dispatch_failed"),
    }
}
