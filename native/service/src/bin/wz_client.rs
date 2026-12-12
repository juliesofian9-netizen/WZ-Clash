//! Narrow JSON/stdin adapter for the WZ desktop process. Never installed as a service.
use anyhow::{Context, Result};
use clash_verge_service_ipc as ipc;
use serde_json::{json, Value};
use std::io::{Read, Write};

#[tokio::main]
async fn main() {
    let response = match run().await {
        Ok(value) => value,
        Err(error) => json!({"code":1,"message":format!("{error:#}"),"data":null}),
    };
    let _ = std::io::stdout().write_all(response.to_string().as_bytes());
}
async fn run() -> Result<Value> {
    let mut input=String::new();std::io::stdin().take(16*1024*1024+1).read_to_string(&mut input)?;
    anyhow::ensure!(input.len()<=16*1024*1024,"request exceeds 16 MB");
    let request:Value=serde_json::from_str(&input)?;
    let command=request["command"].as_str().context("command required")?;
    if command=="info" {
        let paths=ipc::service_paths()?;
        let identity:ipc::OwnerIdentity=serde_json::from_value(request["identity"].clone())?;
        return Ok(json!({"code":0,"data":{"name":ipc::WINDOWS_SERVICE_NAME,"pipe":ipc::IPC_PATH,"corePath":paths.core_dir().join("wz-mihomo.exe"),"controllerPipe":ipc::mihomo_ipc_path(&identity),"ownerTokenFile":ipc::OWNER_TOKEN_FILE_NAME,"testFeature":cfg!(feature="test")}}));
    }
    if command=="version" {return Ok(serde_json::to_value(ipc::get_version().await?)?);}
    let credentials:ipc::OwnerCredentials=serde_json::from_value(request["credentials"].clone())?;
    match command {
        "status" => Ok(serde_json::to_value(ipc::get_status(&credentials).await?)?),
        "logs" => Ok(serde_json::to_value(ipc::get_clash_logs(&credentials).await?)?),
        "start" => {
            let payload:ipc::StartClashRequest=serde_json::from_value(request["payload"].clone())?;
            Ok(serde_json::to_value(ipc::start_clash(&credentials,&payload).await?)?)
        },
        "stop" => {
            let session:ipc::OwnerSessionProof=serde_json::from_value(request["session"].clone())?;
            Ok(serde_json::to_value(ipc::stop_clash(&credentials,&session).await?)?)
        },
        "stage" => {
            let session:ipc::OwnerSessionProof=serde_json::from_value(request["session"].clone())?;
            let runtime:ipc::RuntimeBundle=serde_json::from_value(request["payload"].clone())?;
            Ok(serde_json::to_value(ipc::stage_runtime(&credentials,&session,&runtime).await?)?)
        },
        "readFile" => {
            let session:ipc::OwnerSessionProof=serde_json::from_value(request["session"].clone())?;
            let payload:ipc::RuntimeFileRequest=serde_json::from_value(request["payload"].clone())?;
            Ok(serde_json::to_value(ipc::read_runtime_file(&credentials,&session,&payload).await?)?)
        },
        _ => anyhow::bail!("unsupported desktop service command"),
    }
}
