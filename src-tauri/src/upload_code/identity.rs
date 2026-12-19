//! 只补齐当前仓库缺失的提交身份。错误不携带配置值、凭据或响应体。
use super::UploadResult;
use crate::repo_setup::{git::command, github_api, token_is_plausible};
use serde_json::Value;
use std::{path::Path, process::Output, time::Duration};
use tokio::{process::Command, time::timeout};

const REQUIRED: &str = "identity_required";
const NAME: &str = "user.name";
const EMAIL: &str = "user.email";

async fn git(cmd: &mut Command) -> UploadResult<Output> {
    timeout(Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| REQUIRED)?
        .map_err(|_| REQUIRED)
}

// 不加 --local，让 Git 自行解析系统、全局、include 和仓库配置的优先级。
// --get 只取最终值，仓库显式空值会遮蔽全局值。
async fn missing(mut cmd: Command, key: &str) -> UploadResult<bool> {
    let out = git(cmd.args(["config", "--get", key])).await?;
    match out.status.code() {
        Some(0) => Ok(String::from_utf8_lossy(&out.stdout).trim().is_empty()),
        Some(1) => Ok(true),
        _ => Err(REQUIRED),
    }
}

fn valid_email(value: &str) -> bool {
    let Some((local, domain)) = value.split_once('@') else {
        return false;
    };
    value.len() <= 254
        && !local.is_empty()
        && local.len() <= 64
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && local
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".!#$%&'*+-/=?^_`{|}~".contains(&b))
        && domain.contains('.')
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn checked<'a>(key: &str, raw: &'a str) -> UploadResult<&'a str> {
    let value = raw.trim();
    if raw.chars().any(char::is_control)
        || value.is_empty()
        || value.contains(['<', '>'])
        || (key == NAME
            && (value.chars().count() > 200 || !value.chars().any(char::is_alphanumeric)))
        || (key == EMAIL && !valid_email(value))
    {
        return Err(REQUIRED);
    }
    Ok(value)
}

async fn get(token: &str, url: &str) -> UploadResult<Value> {
    let response = github_api(token, "GET", url, None)
        .await
        .map_err(|_| REQUIRED)?;
    if response.code != 200 {
        return Err(REQUIRED);
    }
    serde_json::from_str(&response.body).map_err(|_| REQUIRED)
}

fn github_email(user: &Value, emails: Option<&Value>) -> UploadResult<String> {
    // visibility 缺失/null、私密、未验证或没有读取邮箱的权限都不公开真实地址。
    if let Some(rows) = emails.and_then(Value::as_array) {
        for row in rows {
            if row["primary"] == true && row["verified"] == true && row["visibility"] == "public" {
                if let Some(email) = row["email"].as_str().filter(|s| valid_email(s)) {
                    return Ok(email.to_owned());
                }
            }
        }
    }
    let id = user["id"].as_u64().filter(|id| *id > 0).ok_or(REQUIRED)?;
    let login = user["login"].as_str().ok_or(REQUIRED)?;
    if login.is_empty()
        || !login
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(REQUIRED);
    }
    Ok(format!("{id}+{login}@users.noreply.github.com"))
}

pub(super) async fn ensure(
    dir: &Path,
    expected: &super::Revision,
    token: &str,
    name: Option<&str>,
    email: Option<&str>,
) -> UploadResult<()> {
    let (need_name, need_email) = tokio::try_join!(
        missing(command(dir, false), NAME),
        missing(command(dir, false), EMAIL),
    )?;
    let mut name = name
        .filter(|_| need_name)
        .map(|s| checked(NAME, s))
        .transpose()?;
    let mut email = email
        .filter(|_| need_email)
        .map(|s| checked(EMAIL, s))
        .transpose()?;

    // 先解析并校验所有缺项，避免请求或输入失败时只写入一半。
    let user;
    let address;
    if (need_name && name.is_none()) || (need_email && email.is_none()) {
        if !token_is_plausible(token) || token != token.trim() {
            return Err(REQUIRED);
        }
        user = get(token, "https://api.github.com/user").await?;
        if need_name && name.is_none() {
            name = Some(checked(NAME, user["login"].as_str().ok_or(REQUIRED)?)?);
        }
        if need_email && email.is_none() {
            let emails = get(token, "https://api.github.com/user/emails").await?;
            if !emails.is_array() {
                return Err(REQUIRED);
            }
            address = github_email(&user, Some(&emails))?;
            email = Some(checked(EMAIL, &address)?);
        }
    }

    for (key, value) in [(NAME, name), (EMAIL, email)] {
        if let Some(value) = value {
            // 请求期间用户可能已自行配置。写入后再确认没有被 include/worktree 遮蔽。
            if missing(command(dir, false), key).await? {
                expected.verify(dir).await?;
                let out = git(command(dir, false).args([
                    "config",
                    "--local",
                    "--replace-all",
                    "--",
                    key,
                    value,
                ]))
                .await?;
                if !out.status.success() || missing(command(dir, false), key).await? {
                    return Err(REQUIRED);
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_verified_public_primary_is_disclosed() {
        let user = json!({"login":"alice", "id":42, "email":"other@example.org"});
        let rows = json!([
            {"email":"private@example.org", "primary":true, "verified":true, "visibility":"private"},
            {"email":"unknown@example.org", "primary":true, "verified":true, "visibility":null},
            {"email":"other@example.org", "primary":false, "verified":true, "visibility":"public"},
            {"email":"bad@example.org", "primary":true, "verified":false, "visibility":"public"}
        ]);
        for emails in [None, Some(&rows)] {
            assert_eq!(
                github_email(&user, emails).unwrap(),
                "42+alice@users.noreply.github.com"
            );
        }
        let public = json!([{"email":"ok@example.org", "primary":true, "verified":true, "visibility":"public"}]);
        assert_eq!(
            github_email(&user, Some(&public)).unwrap(),
            "ok@example.org"
        );
        assert_eq!(github_email(&json!({"login":"alice"}), None), Err(REQUIRED));
    }

    #[test]
    fn rejects_invalid_identity_fields() {
        for name in [" ", "a\n", "a\0b", "A <a@example.org>"] {
            assert_eq!(checked(NAME, name), Err(REQUIRED));
        }
        for email in [
            "a",
            "@example.org",
            "a@@b.org",
            "a b@example.org",
            "a@b..org",
            "a@b.org\r",
        ] {
            assert_eq!(checked(EMAIL, email), Err(REQUIRED));
        }
    }

    #[tokio::test]
    async fn global_inheritance_and_offline_local_overrides() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let global = dir.join("global");
        let run = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .current_dir(dir)
                .env_remove("GIT_DIR")
                .env_remove("GIT_WORK_TREE")
                .env("GIT_CONFIG_GLOBAL", &global)
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success());
            String::from_utf8(out.stdout).unwrap().trim().to_owned()
        };
        run(&["init", "-q", "-b", "main"]);
        let expected = super::super::Revision {
            branch: "main".into(),
            head: None,
        };
        std::fs::write(&global, "[user]\nname = Global\n").unwrap();
        let read = || {
            let mut cmd = command(dir, false);
            cmd.env("GIT_CONFIG_GLOBAL", &global)
                .env("GIT_CONFIG_NOSYSTEM", "1");
            cmd
        };
        assert!(!missing(read(), NAME).await.unwrap());
        assert!(missing(read(), EMAIL).await.unwrap());
        run(&["config", "--local", NAME, "  "]);
        run(&["config", "--local", EMAIL, ""]);
        assert!(missing(read(), NAME).await.unwrap());
        assert_eq!(
            ensure(dir, &expected, "", Some("张三"), Some("bad")).await,
            Err(REQUIRED)
        );
        assert_eq!(run(&["config", "--local", NAME]), "");
        ensure(dir, &expected, "", Some(" 张三 "), Some("a+b@example.org"))
            .await
            .unwrap();
        run(&["config", "--local", EMAIL, ""]);
        ensure(dir, &expected, "", Some("Ignored"), Some("new@example.org"))
            .await
            .unwrap();
        ensure(dir, &expected, "", None, None).await.unwrap();
        assert_eq!(run(&["config", "--local", NAME]), "张三");
        assert_eq!(run(&["config", "--local", EMAIL]), "new@example.org");
    }
}
