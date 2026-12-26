//! RT2: lapisan Rust sangat tipis. Semua logika kasir ada di antarmuka (ui/);
//! Rust hanya mengerjakan hal yang tidak bisa dilakukan WebView dengan aman:
//!  - `http_request`: permintaan HTTP(S) ke server Teloka dan ke TelokaPrintBridge (tanpa batasan CORS/Origin peramban),
//!    dengan sertifikat CA tambahan opsional (mis. CA lokal Caddy). Verifikasi TLS TIDAK pernah dimatikan.
//!  - `store_save` / `store_load`: simpan data master dan antrean transaksi sebagai berkas di folder data aplikasi.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, path::PathBuf, time::Duration};
use tauri::{AppHandle, Manager};

#[derive(Deserialize)]
struct HttpReq {
    method: String,
    url: String,
    token: Option<String>,
    body: Option<Value>,
    timeout_secs: Option<u64>,
    ca_path: Option<String>,
}

#[derive(Serialize)]
struct HttpResp {
    status: u16,
    /// Isi jawaban bila berupa JSON, selain itu null.
    body: Value,
    /// Isi mentah (teks) jawaban.
    text: String,
}

fn build_client(ca_path: &Option<String>, timeout: u64) -> Result<reqwest::Client, String> {
    let mut b = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout))
        .connect_timeout(Duration::from_secs(8))
        .user_agent(concat!("RT2/", env!("CARGO_PKG_VERSION")));
    if let Some(p) = ca_path {
        let p = p.trim();
        if !p.is_empty() {
            let pem = fs::read(p).map_err(|e| format!("Berkas sertifikat CA tidak terbaca ({p}): {e}"))?;
            let cert = reqwest::Certificate::from_pem(&pem)
                .map_err(|e| format!("Sertifikat CA tidak valid (harus berformat PEM): {e}"))?;
            b = b.add_root_certificate(cert);
        }
    }
    b.build().map_err(|e| format!("Gagal menyiapkan koneksi: {e}"))
}

/// Galat jaringan diawali "NET:" agar antarmuka bisa membedakannya dari jawaban galat server.
#[tauri::command]
async fn http_request(req: HttpReq) -> Result<HttpResp, String> {
    let url = req.url.trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Alamat harus diawali http:// atau https://".into());
    }
    let method = reqwest::Method::from_bytes(req.method.trim().to_uppercase().as_bytes())
        .map_err(|_| "Metode HTTP tidak dikenal".to_string())?;
    let timeout = req.timeout_secs.unwrap_or(30).clamp(2, 120);
    let client = build_client(&req.ca_path, timeout)?;

    let mut rb = client.request(method, &url).header("Accept", "application/json");
    if let Some(t) = req.token.as_ref().filter(|t| !t.is_empty()) {
        rb = rb.bearer_auth(t);
    }
    if let Some(b) = req.body.as_ref() {
        rb = rb.json(b);
    }
    let resp = rb.send().await.map_err(|e| {
        if e.is_timeout() {
            "NET: Waktu tunggu habis. Server tidak menjawab.".to_string()
        } else if e.is_connect() {
            format!("NET: Tidak bisa terhubung ke {url}. Periksa alamat server, jaringan, dan sertifikat HTTPS. ({e})")
        } else {
            format!("NET: {e}")
        }
    })?;
    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(|e| format!("NET: Jawaban terputus: {e}"))?;
    let body = serde_json::from_str::<Value>(&text).unwrap_or(Value::Null);
    Ok(HttpResp { status, body, text })
}

fn store_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() || name.len() > 40 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err("Nama penyimpanan tidak valid".into());
    }
    let dir = app.path().app_data_dir().map_err(|e| format!("Folder data aplikasi tidak tersedia: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Folder data tidak bisa dibuat: {e}"))?;
    Ok(dir.join(format!("{name}.json")))
}

#[tauri::command]
fn store_save(app: AppHandle, name: String, data: String) -> Result<(), String> {
    let path = store_path(&app, &name)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, data.as_bytes()).map_err(|e| format!("Gagal menulis data: {e}"))?;
    // tulis ke berkas sementara lalu ganti: data lama tidak rusak bila daya mati di tengah penulisan
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp, &path).map_err(|e| format!("Gagal menyimpan data: {e}"))
}

#[tauri::command]
fn store_load(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let path = store_path(&app, &name)?;
    if !path.exists() {
        return Ok(None);
    }
    fs::read_to_string(&path).map(Some).map_err(|e| format!("Gagal membaca data: {e}"))
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![http_request, store_save, store_load])
        .run(tauri::generate_context!())
        .expect("RT2 gagal dijalankan");
}
