# Homebrowser

Homebrowser mengganti halaman tab baru di browser berbasis Chromium. Atur pintasan per grup, pilih wallpaper sendiri, dan tampilkan catatan atau aktivitas GitHub. Tekan **Z** untuk menyisakan jam dan pencarian.

![Tab baru dengan latar Alpine Dusk dan pintasan favorit](docs/home.jpg)

[Tampilan widget](docs/widgets.jpg) · [Pengaturan](docs/settings.jpg) · [Mode Zen](docs/zen.jpg)

Aset, font, dan kode antarmuka tersedia secara lokal. Tidak ada langkah build.

## Memasang

1. Jika memakai paket ZIP, ekstrak isinya ke folder permanen. Kalau memakai folder proyek ini, langsung lanjut ke langkah berikutnya.
2. Buka halaman ekstensi browser, misalnya `helium://extensions/` di Helium, `chrome://extensions` di Chrome atau `edge://extensions` di Edge.
3. Aktifkan **Developer mode**, pilih **Load unpacked**, lalu pilih folder yang berisi `manifest.json`.
4. Buka tab baru. Bila browser menanyakan perubahan halaman tab baru, pilih untuk mempertahankan Homebrowser.

Setelah mengubah kode, klik **Reload** di kartu ekstensi lalu buka tab baru. Untuk mengembalikan tampilan bawaan, nonaktifkan ekstensi. Browser yang mengelola halaman awal sendiri mungkin perlu mengaktifkan opsi untuk mengizinkan ekstensi mengubah tab baru.

Untuk mencoba tanpa memasang, buka [index.html](index.html). Preferensi file lokal dan ekstensi disimpan terpisah. Mode ekstensi lebih cocok untuk pemakaian harian.

## Mengatur halaman

- Dekatkan kursor ke pojok kanan bawah lalu klik ikon pengaturan. Di layar sentuh, ketuk pojok itu. Kamu juga bisa menekan tombol koma (`,`) saat fokus ada di halaman dan kamu tidak sedang mengetik.
- **Settings → New tab** mengatur sapaan dan tanggal, cuaca, serta mode Zen. Di **Bottom controls**, aktifkan tombol Wallpaper, Widgets, atau Zen jika ingin menampilkannya di bawah. Matikan **Auto-hide settings** agar ikon pengaturan selalu terlihat.
- Di **Settings → Appearance**, ganti nama, format waktu, atau ketebalan jam. **Background blur** mengatur seberapa buram latar di balik kontrol dan widget. **Control dimming** meredupkan area tersebut. **Wallpaper dimming** berlaku untuk seluruh wallpaper.
- Di **Appearance → Shortcut style**, pilih **Dock** untuk satu latar buram di belakang deretan pintasan, **Per icon** untuk blur di sekitar tiap logo, **Soft fade** untuk tampilan versi 1.1 yang memudar di tepi, atau **Plain** untuk menampilkan pintasan tanpa blur.
- **Shortcut blur** mengatur kekuatan blur khusus pintasan. Tiap gaya menyimpan nilai yang kamu atur sendiri. Sebelum nilai khusus dipilih, Dock mengikuti 75% dari **Background blur**, sedangkan Per icon dan Soft fade mengikuti 50%. Pada Plain, penggeser ini dinonaktifkan.
- Pilihan langsung tersimpan dan berlaku di tab Homebrowser lain pada profil yang sama. Untuk mengembalikan gaya lama, pilih **Soft fade**. **Reset appearance** juga mengatur ulang wallpaper aktif, ketebalan jam dan semua setelan blur.
- Buka **Settings → Wallpaper** untuk memilih latar lain. Satu gambar pribadi JPG, PNG, WebP atau AVIF statis hingga 15 MB bisa disimpan di perangkat. Saat tab dibuka, latar gelap bisa terlihat sebentar sampai gambar pribadi siap ditampilkan.
- Klik kota di kanan atas untuk mengganti Jakarta dengan kota pilihanmu. Sapaan awal tidak menyertakan nama. Waktu mengikuti jam perangkat.
- Klik logo mesin pencari untuk memilih Google, DuckDuckGo, Bing atau Brave. Ketik alamat web atau kata kunci lalu tekan Enter.
- Tekan **+** di sebelah grup untuk menambah, mengganti nama atau menghapus grup. Tekan **Add** untuk membuat pintasan. Arahkan kursor ke pintasan untuk menemukan menu **…**. Seret pintasan untuk menyusun ulang atau menjatuhkannya ke grup lain.
- Di **Settings → Widgets**, pilih Quick note, Recent projects atau GitHub Contributions. Tambah, hapus, dan geser urutan dengan tombol panah. Untuk GitHub, isi nama akun publik lalu pilih **Save**. Grafik menampilkan 22 minggu terakhir. Total di bawahnya mencakup setahun.
- Saat fokus ada di halaman, tekan **/** untuk memilih kolom pencarian, **Z** untuk mode Zen, atau **Esc** untuk menutup panel atau keluar dari Zen. **Ctrl+K** juga berfungsi bila browser meneruskannya ke halaman.

## Penyimpanan dan jaringan

Pengaturan, catatan, pintasan, dan cache ada di penyimpanan lokal browser. Wallpaper pribadi disimpan di IndexedDB. Menghapus data ekstensi dapat menghapusnya. Tidak ada sinkronisasi akun atau permintaan lokasi GPS.

Cuaca menggunakan Open-Meteo dan pencarian kota memakai data GeoNames melalui Open-Meteo. Pengguna dapat mematikan cuaca. Jika koneksi gagal, pembacaan sebelumnya yang berumur hingga 24 jam dapat ditampilkan dengan penanda cached. Fitur GitHub hanya mengambil data ketika widget terkait diaktifkan dan nama pengguna tersedia. Recent projects menggunakan api.github.com, sedangkan grafik menggunakan github-contributions-api.jogruber.de. Layanan tersebut menerima nama pengguna publik. Layanan pencarian menerima kueri setelah pengguna mengirimnya.

## Pengujian

Jalankan `node --test tests/*.test.cjs` dengan Node.js modern. Tes unit memakai data simulasi untuk cuaca dan GitHub. Untuk pemeriksaan langsung, muat folder sebagai ekstensi di profil uji Chromium, lalu coba perpindahan kota, wallpaper, grup, pengurutan pintasan, widget, dan perubahan tampilan setelah memuat ulang.

Jika modul Node.js `playwright` dan Chromium untuk Playwright tersedia, jalankan `node tests/settings-ui.cjs` dan `node tests/wallpaper-startup.cjs`. Keduanya memakai profil uji terpisah. Tes wallpaper memperlambat pembacaan IndexedDB untuk memeriksa apakah gambar bawaan muncul selama pemuatan.

## Aset

Inter dan Quicksand dari Fontsource, ikon antarmuka dari Lucide, dan sejumlah ikon merek dari Simple Icons. Lisensi disertakan di folder assets. Merek adalah milik pemilik masing-masing. Wallpaper Alpine Dusk dibuat menggunakan ImageGen bawaan. Prompt lengkap tersedia di [docs/wallpaper-prompt.txt](docs/wallpaper-prompt.txt).
