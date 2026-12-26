# RT2: kasir dan sales untuk server Teloka (Rust + Tauri 2, Windows 64-bit)

Satu aplikasi desktop dengan dua mode. Mode ditentukan peran akun di server Teloka:
- **Kasir**: akun yang punya izin `shift.open`. Buka dan tutup shift, jual, bayar, cetak struk. Wajib online.
- **Sales**: akun tanpa izin shift. Jual keliling; bila server tidak terjangkau, transaksi masuk antrean dan dikirim otomatis (aman dikirim ulang karena memakai `client_uuid`).

RT2 adalah klien dari **server Teloka yang sudah ada**. Harga, diskon, pajak, stok, dan batas kredit selalu dihitung server (Mobile API v1, `docs/MOBILE_API.md` di proyek Teloka). Tidak ada database di RT2 selain salinan master barang/pelanggan dan antrean transaksi (berkas JSON di folder data aplikasi).

## Fitur versi 0.1.2
- Masuk (alamat server, kode cabang, pengguna, kata sandi), tes koneksi
- Unduh master barang dan pelanggan bertahap, hanya bila berubah (hash manifest)
- Cari barang (banyak kata, urutan bebas, scan barcode lewat Enter), filter kategori
- Keranjang, jumlah, diskon per barang (jika diizinkan), nomor seri, pilih pelanggan (harga mengikuti tingkat harga pelanggan)
- Total dihitung server lewat `/api/cart/quote` (perkiraan lokal saat offline)
- Bayar multi metode, kembalian, piutang (tempo) untuk pelanggan
- Shift kasir: buka (pilih terminal, uang awal), tutup (hitung pecahan, pengaman selisih besar)
- Struk: pratinjau teks dari server, cetak lewat **TelokaPrintBridge** (`POST /print`) atau dialog cetak Windows
- Antrean offline mode sales, tombol "Terima total" bila total server berubah

## Build otomatis di GitHub
1. Buat repositori baru, unggah **isi** folder ini (bukan folder pembungkusnya).
2. Tab *Actions* > *Build RT2 Windows x64* berjalan otomatis saat push ke `main`, atau jalankan manual (*Run workflow*).
3. Hasil (installer `.exe` NSIS dan `rt2.exe`) ada di *Artifacts* `RT2-windows-x64`. Buat tag `v0.1.0` untuk membuat GitHub Release otomatis.
4. Setelah build pertama berhasil, commit `Cargo.lock` yang dihasilkan agar build berikutnya konsisten.

## Build lokal (Windows)
Butuh Rust (MSVC toolchain), Visual Studio Build Tools (C++), dan WebView2 (sudah ada di Windows 10/11 terbaru):
```
cargo install tauri-cli --version "^2" --locked
cargo tauri dev        # mode pengembangan
cargo tauri build      # installer di src-tauri/target/release/bundle/nsis
```

## Tanpa internet / tanpa browser
Installer memakai `webviewInstallMode: offlineInstaller`: runtime WebView2 ikut di dalam installer (ukuran sekitar 130 MB lebih besar), jadi komputer tanpa internet dan tanpa Edge tetap bisa memasang dan menjalankan RT2. Pemasangan WebView2 berjalan senyap bila belum ada.

## HTTPS dan sertifikat lokal Caddy
Verifikasi sertifikat **tidak pernah dimatikan**. Bila server Teloka memakai `tls internal` (CA lokal Caddy), pilih salah satu:
- pasang CA lokal Caddy di Windows (RT2 memakai penyimpanan sertifikat Windows), atau
- isi jalur berkas CA berformat PEM di layar masuk / Pengaturan.

## TelokaPrintBridge
RT2 memanggil bridge dari sisi Rust (tanpa header `Origin` peramban). Bila bridge menolak, periksa pengaturan alamat yang diizinkan (AllowedOrigins) di aplikasi bridge. Alamat bawaan `http://127.0.0.1:8085`. Printer LAN lebih dari satu (pilih menurut nama printer) belum diatur dari RT2 karena format konfigurasinya belum dicatat; pilih printer di aplikasi bridge.

## Struktur
- `src-tauri/`: Rust. Hanya tiga perintah: `http_request` (HTTP/HTTPS via reqwest + rustls), `store_save`, `store_load`.
- `ui/`: antarmuka HTML/CSS/JS murni (tanpa bundler). `js/api.js` jembatan ke Rust, `js/app.js` logika kasir/sales.
- `.github/workflows/build-windows.yml`: build Windows x64.

## Status pengujian (jujur)
Antarmuka diuji di Chromium dengan server tiruan (masuk, unduh master, keranjang, bayar, struk). **Kode Rust belum pernah dikompilasi** (sandbox penyusun tidak punya akses ke crates.io), dan aplikasi belum dicoba di Windows, dengan server Teloka/Firebird sungguhan, atau dengan printer. Perkirakan perlu satu dua perbaikan kecil setelah build pertama di GitHub.
