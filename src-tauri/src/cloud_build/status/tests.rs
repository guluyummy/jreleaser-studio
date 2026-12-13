use super::*;
use serde_json::json;

fn query() -> Query<'static> {
    Query {
        owner: "studio",
        repo: "app",
        sha: "66410db62a74afcc60cbded258d0abca3969d54c",
        tag: "v0.3.2",
        workflow: Some(".github/workflows/release.yml"),
    }
}

fn response(code: u16, body: String) -> HttpResponse {
    HttpResponse {
        code,
        body,
        headers: vec![],
    }
}

#[test]
fn waiting_then_only_latest_matching_tag_push_on_exact_commit_and_workflow() {
    let q = query();
    assert!(q.valid());
    let waiting = serde_json::to_value(q.waiting()).unwrap();
    assert_eq!(waiting["status"], "waiting");
    assert_eq!(waiting["jobs"], json!([]));
    assert_eq!(
        waiting["actionsUrl"],
        "https://github.com/studio/app/actions"
    );
    assert_eq!(
        waiting["releasesUrl"],
        "https://github.com/studio/app/releases"
    );
    let base = json!({"head_branch":q.tag,"event":"push","path":q.workflow,"head_sha":q.sha,"id":10,"created_at":"2026-12-13T08:13:00Z","status":"in_progress","conclusion":null});
    let mut latest = None;
    for (field, other) in [
        ("head_branch", "main"),
        ("head_branch", "v0.3.1"),
        ("event", "workflow_dispatch"),
        ("head_sha", "different"),
        ("path", ".github/workflows/test.yml"),
    ] {
        let mut unrelated = base.clone();
        unrelated[field] = json!(other);
        select_latest(
            &q,
            &mut latest,
            vec![serde_json::from_value(unrelated).unwrap()],
        );
        assert!(latest.is_none());
    }
    let mut newer = base.clone();
    newer["id"] = json!(11);
    let runs: Runs = parse(response(
        200,
        json!({"total_count":2,"workflow_runs":[newer,base]}).to_string(),
    ))
    .unwrap();
    select_latest(&q, &mut latest, runs.workflow_runs);
    let chosen = latest.unwrap();
    assert_eq!(chosen.id, 11);
    assert_eq!(chosen.state.normalized().unwrap(), ("in_progress", None));
}

#[test]
fn matrix_jobs_keep_names_and_normalize_terminal_results() {
    let data = json!({"total_count":4,"jobs":[
        {"name":"Build (macos-latest)","status":"completed","conclusion":"success"},
        {"name":"Build / Windows","status":"completed","conclusion":"timed_out"},
        {"name":"Upload Release","status":"completed","conclusion":"cancelled"},
        {"name":"Check","status":"queued","conclusion":null}
    ]});
    let jobs: Jobs = parse(response(200, data.to_string())).unwrap();
    let jobs: Vec<_> = jobs
        .jobs
        .into_iter()
        .map(|j| job(j, "not-in-names").unwrap())
        .collect();
    assert_eq!(jobs[0].conclusion, Some("success"));
    assert_eq!(jobs[1].name, "Build / Windows");
    assert_eq!(jobs[1].conclusion, Some("failure"));
    assert_eq!(jobs[2].conclusion, Some("cancelled"));
    assert_eq!(jobs[3].status, "queued");
    assert!(more(1, 100, 101));
    assert!(!more(2, 1, 101));
}

#[test]
fn rejected_responses_never_return_server_text() {
    for (code, error) in [
        (401, "auth"),
        (403, "auth"),
        (429, "rate_limit"),
        (500, "api_failed"),
        (200, "api_failed"),
    ] {
        assert_eq!(
            parse::<Jobs>(response(code, "invalid response".into()))
                .err()
                .as_deref(),
            Some(error)
        );
    }
    assert!(!Query {
        repo: "..",
        ..query()
    }
    .valid());
    assert!(Query {
        workflow: Some(".github/workflows/发布 双端.yaml"),
        ..query()
    }
    .valid());
    assert!(!Query {
        workflow: Some(".github/workflows/../test.yml"),
        ..query()
    }
    .valid());
}
