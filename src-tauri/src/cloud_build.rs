//! Dual-platform releases push a tag. Single-platform builds dispatch a workflow.
mod dispatch;
mod git;
pub mod status;
pub mod template;
#[cfg(test)]
mod tests;

use crate::repo_setup::{remote_https_url, token_is_plausible, validate_owner_repo};
use std::path::Path;

type BuildResult<T> = Result<T, &'static str>;

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudBuild {
    tag: String,
    head_sha: String,
    workflow: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

fn release_tag(version: &str) -> BuildResult<String> {
    let version = version.trim();
    let number = version.strip_prefix('v').unwrap_or(version);
    if number.is_empty()
        || number.len() > 200
        || !number.as_bytes()[0].is_ascii_alphanumeric()
        || !number
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
        || number.contains("..")
        || number.ends_with('.')
        || number.ends_with(".lock")
    {
        return Err("invalid_input");
    }
    Ok(format!("v{number}"))
}

struct BuildSpec<'a> {
    dir: &'a Path,
    owner: &'a str,
    repo: &'a str,
    tag: &'a str,
    target: Option<&'static str>,
}

#[derive(Clone, Copy)]
enum Operation<'a> {
    Check,
    Trigger {
        head: Option<&'a str>,
        branch: Option<&'a str>,
    },
}

async fn execute(
    project_dir: &str,
    owner: &str,
    repo: &str,
    version: &str,
    target: Option<&str>,
    operation: Operation<'_>,
) -> BuildResult<CloudBuild> {
    let (owner, repo) = (owner.trim(), repo.trim());
    if !validate_owner_repo(owner, repo) || project_dir.trim().is_empty() {
        return Err("invalid_input");
    }
    let tag = release_tag(version)?;
    let dir = Path::new(project_dir)
        .canonicalize()
        .map_err(|_| "invalid_project")?;
    execute_with_remote(
        BuildSpec {
            dir: &dir,
            owner,
            repo,
            tag: &tag,
            target: dispatch::target(target)?,
        },
        operation,
        remote_https_url(owner, repo),
        crate::vault::read_secret,
        dispatch::Request::send,
    )
    .await
}

async fn execute_with_remote(
    spec: BuildSpec<'_>,
    operation: Operation<'_>,
    url: String,
    read_secret: impl FnOnce() -> Result<Option<String>, String>,
    send: impl AsyncFnOnce(&dispatch::Request, &str) -> BuildResult<()>,
) -> BuildResult<CloudBuild> {
    let BuildSpec {
        dir,
        owner,
        repo,
        tag,
        target,
    } = spec;
    let mut local = git::inspect(dir, owner, repo, tag, target, operation).await?;
    let token = read_secret()
        .map_err(|_| "token_missing")?
        .ok_or("token_missing")?;
    if !token_is_plausible(&token) {
        return Err("token_missing");
    }
    let remote = git::Remote::new(url, token.trim()).await?;
    remote.check(&local).await?;
    if matches!(operation, Operation::Trigger { .. }) {
        let current = git::inspect(
            dir,
            owner,
            repo,
            tag,
            target,
            Operation::Trigger {
                head: Some(&local.build.head_sha),
                branch: local.build.branch.as_deref(),
            },
        )
        .await?;
        if current.branch != local.branch {
            return Err("head_changed");
        }
        if let Some(target) = target {
            let request = dispatch::Request::new(owner, repo, &local.build, target);
            send(&request, token.trim()).await?;
            local.build.request_id = Some(request.id);
        } else {
            remote.publish(dir, &local.build).await?;
        }
    }
    Ok(local.build)
}

#[tauri::command]
pub async fn check_cloud_build_ready(
    project_dir: String,
    owner: String,
    repo: String,
    version: String,
    target: Option<String>,
) -> Result<CloudBuild, String> {
    execute(
        &project_dir,
        &owner,
        &repo,
        &version,
        target.as_deref(),
        Operation::Check,
    )
    .await
    .map_err(String::from)
}

#[tauri::command]
pub fn generate_cloud_workflow_template(
    project_dir: String,
) -> Result<template::WorkflowTemplate, String> {
    template::generate_workflow_template(&project_dir).map_err(String::from)
}

async fn check_tag_absent_with_remote(
    dir: &Path,
    tag: &str,
    url: String,
    read_secret: impl FnOnce() -> Result<Option<String>, String>,
) -> BuildResult<String> {
    git::ensure_local_tag_absent(dir, tag).await?;
    let token = read_secret()
        .map_err(|_| "token_missing")?
        .ok_or("token_missing")?;
    if !token_is_plausible(&token) {
        return Err("token_missing");
    }
    let remote = git::Remote::new(url, token.trim()).await?;
    remote.ensure_tag_absent(tag).await?;
    Ok(tag.to_owned())
}

#[tauri::command]
pub async fn check_release_tag_absent(
    project_dir: String,
    owner: String,
    repo: String,
    version: String,
) -> Result<String, String> {
    let (owner, repo) = (owner.trim(), repo.trim());
    if !validate_owner_repo(owner, repo) || project_dir.trim().is_empty() {
        return Err("invalid_input".to_string());
    }
    let tag = release_tag(&version).map_err(String::from)?;
    let dir = Path::new(&project_dir)
        .canonicalize()
        .map_err(|_| "invalid_project".to_string())?;
    check_tag_absent_with_remote(
        &dir,
        &tag,
        remote_https_url(owner, repo),
        crate::vault::read_secret,
    )
    .await
    .map_err(String::from)
}

#[tauri::command]
pub async fn trigger_cloud_build(
    project_dir: String,
    owner: String,
    repo: String,
    version: String,
    target: Option<String>,
    expected_head: Option<String>,
    expected_branch: Option<String>,
) -> Result<CloudBuild, String> {
    execute(
        &project_dir,
        &owner,
        &repo,
        &version,
        target.as_deref(),
        Operation::Trigger {
            head: expected_head.as_deref(),
            branch: expected_branch.as_deref(),
        },
    )
    .await
    .map_err(String::from)
}
