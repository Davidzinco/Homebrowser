# Homebrowser

Homebrowser mengganti halaman tab baru di browser berbasis Chromium. Atur pintasan per grup, pilih wallpaper sendiri, dan tampilkan catatan atau aktivitas GitHub. Tekan **Z** untuk menyisakan jam dan pencarian.

![Dock dan tiga widget berbagi satu latar lembut di atas wallpaper Alpine Dusk](docs/dock.jpg)

[Tanpa widget](docs/home.jpg) · [Enam widget](docs/planner.jpg) · [Widget GitHub](docs/widgets.jpg) · [Mode Zen](docs/zen.jpg)

[Pengaturan](docs/settings.jpg) · [Font dan ikon](docs/appearance.jpg) · [Pengaturan pencarian](docs/search.jpg) · [Urutan saran](docs/suggestions.jpg)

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
- **Clock font** menampilkan contoh angka dari Quicksand, Inter, Fredoka, Fraunces, dan JetBrains Mono. Klik contoh untuk memilih font. **Clock weight** mengatur ketebalannya.
- Di **Shortcut icons**, **Mist** menampilkan logo bernuansa lembut dan mengembalikan warna asli saat disorot atau difokuskan lewat keyboard. **Original** selalu memakai warna asli, sedangkan **Mono** memakai satu warna terang. Kombinasi **Mist** dan **Dock** memudarkan tepi latar ke wallpaper.
- Di **Appearance → Shortcut style**, pilih **Dock** untuk satu latar buram di belakang deretan pintasan, **Per icon** untuk blur di sekitar tiap logo, **Soft fade** untuk tampilan versi 1.1 yang memudar di tepi, atau **Plain** untuk menampilkan pintasan tanpa blur.
- Ketika widget aktif, **Dock** menyatukan pintasan dan widget dalam [satu latar yang memudar ke wallpaper](docs/dock.jpg). Jika semua widget disembunyikan, tampilan Dock kembali seperti semula.
- **Shortcut blur** mengatur kekuatan blur khusus pintasan. Tiap gaya menyimpan nilai yang kamu atur sendiri. Sebelum nilai khusus dipilih, Dock mengikuti 75% dari **Background blur**, sedangkan Per icon dan Soft fade mengikuti 50%. Pada Plain, penggeser ini dinonaktifkan.
- Pilihan langsung tersimpan dan berlaku di tab Homebrowser lain pada profil yang sama. Untuk warna ikon versi 1.4.0, pilih **Original**. **Reset appearance** mengembalikan Quicksand, Mist, Dock, wallpaper bawaan, ketebalan jam, serta setelan blur.
- Buka **Settings → Wallpaper** untuk memilih latar lain. Satu gambar pribadi JPG, PNG, WebP atau AVIF statis hingga 15 MB bisa disimpan di perangkat. Saat tab dibuka, latar gelap bisa terlihat sebentar sampai gambar pribadi siap ditampilkan.
- Klik kota di kanan atas untuk mengganti Jakarta dengan kota pilihanmu. Sapaan awal tidak menyertakan nama. Waktu mengikuti jam perangkat.
- Klik logo mesin pencari untuk memilih Google, DuckDuckGo, Bing atau Brave. Ketik alamat web atau kata kunci lalu tekan Enter.
- Tekan **+** di sebelah grup untuk menambah, mengganti nama atau menghapus grup. Tekan **Add** untuk membuat pintasan. Arahkan kursor ke pintasan untuk menemukan menu **…**. Seret pintasan untuk menyusun ulang atau menjatuhkannya ke grup lain.
- Saat fokus ada di halaman, tekan **/** untuk memilih kolom pencarian, **Z** untuk mode Zen, atau **Esc** untuk menutup panel atau keluar dari Zen. **Ctrl+K** juga berfungsi bila browser meneruskannya ke halaman.

## Saran pencarian

**Settings → Search** mengatur kolom pencarian di halaman Homebrowser. Secara bawaan, hanya pintasan lokal yang muncul. Pilih hasil dengan klik atau tombol ↑ dan ↓ lalu Enter. Tekan Esc untuk menutup daftar tanpa menghapus ketikan.

- **Open tabs** mencari judul dan alamat di tab biasa. Pilih **Switch to tab** untuk mengaktifkan tab tersebut. Enter pada alamat yang sama persis juga mengaktifkan tab yang ada. Tab Homebrowser tetap terbuka.
- **Browsing history** menambahkan hasil dari riwayat browser. Homebrowser tidak menyalin riwayat ke penyimpanan aplikasi.
- **Google suggestions** mengirim teks yang sedang diketik ke suggestqueries.google.com sebelum Enter ditekan, termasuk saat memakai mesin pencari lain. Hindari mengetik informasi rahasia. Memilih saran menggunakan mesin pencari yang aktif.

Jika **Google suggestions** aktif, saran Google muncul di atas hasil lokal. Dari tujuh tempat yang tersedia, hingga dua disisihkan untuk hasil lokal yang cocok. Saat koneksi lambat atau terputus, hasil lokal tetap bisa dipilih. Urutan tidak berubah saat kamu sudah menavigasi daftar.

Ketiga sumber tambahan memerlukan ekstensi dan izin masing-masing. Matikan satu sumber untuk mencabut izinnya. Mematikan **Search suggestions** menjeda seluruh saran dan perpindahan tab tanpa menghapus pilihan sumber.

Jika sakelar langsung mati tanpa dialog izin setelah pembaruan, buka `helium://extensions/` atau `chrome://extensions/`, klik **Reload** pada kartu Homebrowser, lalu coba di tab baru. Memuat ulang halaman saja dapat membuat browser tetap memakai daftar izin lama. Tidak perlu mencopot ekstensi.

## Widget

Di **Settings → Widgets**, gunakan **Add**, tombol panah untuk mengubah urutan, dan **×** untuk menyembunyikan widget. Data lokal widget tetap tersimpan saat disembunyikan.

- **Daily focus** menyimpan tiga prioritas. Centang tugas selesai atau gunakan ikon pensil untuk mengganti atau menghapusnya. Daftar tidak dikosongkan otomatis saat tengah malam.
- **Continue later** menyimpan hingga 30 tautan yang kamu masukkan sendiri.
- **Workspace** menyimpan hingga delapan grup. Masukkan 1–10 alamat per grup, satu alamat per baris. Klik nama grup untuk membuka semua tautan. Mode file lokal bisa terkena pemblokiran pop-up.
- **Countdown** menghitung selisih hari ke tanggal pilihan. **Mini calendar** menyimpan satu agenda per tanggal. Pilih tanggal lalu klik **Add event**.
- **Weather forecast** menampilkan prakiraan lima hari. Klik kota untuk mengubah lokasi. Widget ini tetap dapat meminta data cuaca saat indikator cuaca di atas disembunyikan. Hapus widget dan matikan **Weather** untuk menghentikan kedua jenis permintaan.
- **Quick note** menyimpan catatan lokal. Untuk **Recent projects** dan **GitHub contributions**, isi nama akun publik lalu pilih **Save**. Grafik menampilkan 22 minggu terakhir dan totalnya mencakup setahun.

## Penyimpanan dan jaringan

Pengaturan, catatan, pintasan, dan cache ada di penyimpanan lokal browser. Wallpaper pribadi disimpan di IndexedDB. Menghapus data ekstensi dapat menghapusnya. Tidak ada sinkronisasi akun atau permintaan lokasi GPS.

Cuaca menggunakan Open-Meteo dan pencarian kota memakai data GeoNames melalui Open-Meteo. Pengguna dapat mematikan cuaca. Jika koneksi gagal, pembacaan sebelumnya yang berumur hingga 24 jam dapat ditampilkan dengan penanda cached. Fitur GitHub hanya mengambil data ketika widget terkait diaktifkan dan nama pengguna tersedia. Recent projects menggunakan api.github.com, sedangkan grafik menggunakan github-contributions-api.jogruber.de. Layanan tersebut menerima nama pengguna publik. Mesin pencari yang dipilih menerima kueri saat dikirim. Saran daring Google bersifat opsional seperti dijelaskan di atas.

## Pengujian

Jalankan `node --test tests/*.test.cjs` dengan Node.js modern. Tes unit memakai data simulasi untuk cuaca dan GitHub. Untuk pemeriksaan langsung, muat folder sebagai ekstensi di profil uji Chromium, lalu coba perpindahan kota, wallpaper, grup, pengurutan pintasan, widget, dan perubahan tampilan setelah memuat ulang.

Jika modul Node.js `playwright` dan Chromium untuk Playwright tersedia, jalankan `node tests/settings-ui.cjs` dan `node tests/wallpaper-startup.cjs`. Uji tambahan tersedia melalui `node tests/appearance.cjs`, `node tests/catalog.cjs`, `node tests/dashboard.cjs`, dan `node tests/search-ui.cjs`. Pengujian menggunakan profil terpisah. Tes pencarian memakai simulasi izin dan sumber data. Tes wallpaper memperlambat pembacaan IndexedDB untuk memeriksa apakah gambar bawaan muncul selama pemuatan.

## Aset

Inter, Quicksand, Fredoka, Fraunces, dan JetBrains Mono dari Fontsource, ikon antarmuka dari Lucide, dan sejumlah ikon merek dari Simple Icons. Lisensi disertakan di folder assets. Merek adalah milik pemilik masing-masing. Wallpaper Alpine Dusk dibuat menggunakan ImageGen bawaan. Prompt lengkap tersedia di [docs/wallpaper-prompt.txt](docs/wallpaper-prompt.txt).
