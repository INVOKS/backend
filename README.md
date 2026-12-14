**Nama Project:** INVOKS (Inventaris & Booking Kampus)

| No | Nama Lengkap | NIM | Peran |
|---|---|---|---|
| 1 | `Muhammad Mu'taz Syafiq` | `<NIM 253140700111034>` | `<Backend Developer>` |
| 2 | `Cantika Rizky Rahmayanti Putri` | `<NIM 253140700111031>` | `<Frontend Developer>` |
| 3 | `Bilqis Nailatul Muna` | `<NIM 253140707111109>` | `<Frontend Developer>` |

# INVOKS Backend API

Layanan backend REST API untuk sistem peminjaman ruangan dan barang kampus **INVOKS** yang melayani aplikasi mobile (`frontend_mobile/`) dan web admin (`fe-web/`).

- **Bahasa & Runtime:** TypeScript (ESM), Node.js
- **Framework Web:** Express 5
- **Database & ORM:** MySQL + Drizzle ORM (`drizzle-kit` untuk migrasi)
- **Media & Layanan Eksternal:** Cloudinary (gambar), Nodemailer/SMTP (OTP & email), Google Gemini API `@google/genai` (INVOKS AI)

---

## 1. Struktur Folder Utama

```text
backend/
├── docs/                  # Dokumentasi internal backend (backend_invoks.md)
├── drizzle/               # File migrasi SQL & metadata snapshot Drizzle
├── scripts/
│   ├── seed.ts            # Seed awal (akun admin, gedung, kategori barang, system_settings)
│   └── test-gemini.ts     # Utilitas CLI uji koneksi Gemini API
├── src/
│   ├── config/            # Konfigurasi layanan eksternal (cloudinary.ts)
│   ├── controllers/       # Handler HTTP request/response
│   ├── db/
│   │   ├── index.ts       # Pool koneksi MySQL & instance Drizzle
│   │   └── schema/        # Definisi skema tabel Drizzle (20 tabel)
│   ├── jobs/              # Job latar belakang (reminder.job.ts)
│   ├── middlewares/       # Auth JWT, upload multer, validasi Zod, idempotency, error handler
│   ├── modules/
│   │   └── ai/            # Modul INVOKS AI (controller, service, parser, scorer, explainer)
│   ├── routes/            # Definisi endpoint Express
│   ├── services/          # Logika bisnis & query database
│   ├── types/             # Deklarasi tipe TypeScript
│   ├── utils/             # Helper datetime (Asia/Jakarta), mailer, response, AppError
│   ├── validators/        # Skema validasi input Zod
│   ├── app.ts             # Setup Express, CORS, routing, error handler
│   └── server.ts          # Entrypoint server & inisialisasi startup
├── drizzle.config.ts
├── package.json
└── tsconfig.json
```

---

## 2. Daftar Library / Package Utama

Diambil dari `package.json`:

### Dependencies
| Package | Versi | Kegunaan |
|---|---|---|
| `express` | `^5.3.0` | Framework HTTP REST API |
| `drizzle-orm` | `^0.45.4` | ORM query builder untuk MySQL |
| `mysql2` | `^3.24.6` | Driver & connection pool MySQL |
| `zod` | `^4.6.7` | Validasi payload request, query, & output AI |
| `drizzle-zod` | `^0.8.3` | Integrasi skema Drizzle & Zod |
| `jsonwebtoken` | `^9.0.3` | Pembuatan dan verifikasi token JWT |
| `bcrypt` | `^6.0.0` | Hashing password pengguna |
| `multer` | `^2.5.0` | Penanganan upload file (`memoryStorage`) |
| `cloudinary` | `^2.11.0` | Upload dan penghapusan gambar (`invoks/rooms`, `invoks/items`, avatar) |
| `nodemailer` | `^10.6.0` | Pengiriman email OTP lupa password & pengingat |
| `@google/genai` | `^3.6.1` | SDK Google Gemini API untuk INVOKS AI |
| `cors` | `^2.8.6` | Pengaturan Cross-Origin Resource Sharing |
| `dotenv` | `^18.0.8` | Pembacaan variabel environment dari `.env` |

### DevDependencies
| Package | Versi | Kegunaan |
|---|---|---|
| `typescript` | `^7.0.2` | Compiler & typecheck TypeScript |
| `tsx` | `^4.23.15` | Runner TypeScript untuk development & skrip |
| `drizzle-kit` | `^0.31.11` | Generator & runner migrasi database |
| `@types/*` | — | Tipe TypeScript untuk `node`, `express`, `bcrypt`, `cors`, `jsonwebtoken`, `multer`, `nodemailer` |

---

## 3. Konfigurasi Environment

Salin `.env.example` menjadi `.env` di folder `backend/`, lalu isi nilainya sesuai lingkungan Anda. **Jangan pernah meng-commit `.env` atau membagikan nilai kredensial.**

| Kelompok | Nama Variabel | Kegunaan |
|---|---|---|
| Server & CORS | `NODE_ENV`, `HOST`, `PORT`, `APP_URL`, `CORS_ORIGIN` | Mode runtime, alamat binding server, URL publik, dan daftar origin CORS yang diizinkan |
| Database MySQL | `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_CONNECTION_LIMIT` | Koneksi dan batas pool ke server MySQL |
| Autentikasi JWT | `JWT_SECRET`, `JWT_EXPIRES_IN`, `JWT_REMEMBER_EXPIRES_IN` | Secret penandatanganan JWT serta masa berlaku token normal & *remember me* |
| Seed Admin | `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Akun admin awal yang dibuat oleh skrip `npm run db:seed` |
| Upload & Cloudinary | `UPLOAD_DIR`, `MAX_UPLOAD_MB`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Batas ukuran upload gambar (maks. 5 MB) dan kredensial penyimpanan media Cloudinary |
| Job Pengingat | `REMINDER_JOB_ENABLED`, `REMINDER_JOB_INTERVAL_MS`, `REMINDER_DUE_SOON_MINUTES` | Pengaturan interval dan ambang waktu pengingat pengembalian barang |
| Email SMTP | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Konfigurasi server SMTP untuk pengiriman email OTP dan notifikasi |
| INVOKS AI | `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_TIMEOUT_MS`, `AI_MAX_INPUT_CHARS` | API key & model Gemini, batas timeout panggilan AI, serta batas panjang input chat |

---

## 4. Instalasi, Migrasi, Seed, & Menjalankan Server

### 4.1 Instalasi Dependency

```bash
cd backend
npm install
```

### 4.2 Migrasi & Seed Database

Pastikan server MySQL sudah aktif dan database target (sesuai `DB_NAME`) sudah dibuat dalam keadaan kosong:

```bash
# 1. Terapkan migrasi skema Drizzle (jangan ubah folder drizzle/)
npm run db:migrate

# 2. Isi data awal (akun admin, gedung KP/BNI/Dieng, kategori Elektronik/Furnitur, system_settings)
npm run db:seed
```

### 4.3 Verifikasi Kode & Build

```bash
# Pengecekan tipe TypeScript tanpa menghasilkan file build
npm run typecheck

# Compile TypeScript ke folder dist/
npm run build
```

### 4.4 Menjalankan Server

```bash
# Mode development (auto-reload dengan tsx watch)
npm run dev

# Mode production (jalankan setelah npm run build)
npm start
```

Server default berjalan pada `http://localhost:5000` dengan endpoint cek kesehatan di `GET /api/health`.

### 4.5 Perintah Tambahan

| Perintah | Deskripsi |
|---|---|
| `npm run db:generate` | Membuat file migrasi baru bila ada perubahan skema (tidak dijalankan untuk operasi normal) |
| `npm run db:studio` | Membuka antarmuka Drizzle Studio untuk inspeksi database |
| `npm run test:gemini` | Menguji koneksi `GEMINI_API_KEY` dan `GEMINI_MODEL` secara manual |

---

## 5. Fitur & Endpoint Utama

Seluruh endpoint berada di bawah prefix `/api` (didaftarkan di `src/app.ts`):

| Endpoint | Fungsi |
|---|---|
| `GET /api/health` | Status kesehatan server |
| `/api/auth` | Login, registrasi user, lupa password (OTP email), reset password |
| `/api/profile` | Profil pengguna & upload/ubah foto profil |
| `/api/home` | Data beranda & item/ruangan favorit (`GET /api/home/favorites`) |
| `/api/buildings`, `/api/facilities` | Master data gedung (`KP`, `BNI`, `Dieng`) dan fasilitas |
| `/api/rooms` | CRUD ruangan, deskripsi & fasilitas ruangan, arsip/aktifkan kembali, **Safe Hard Delete** (`DELETE /api/rooms/:id`), ketersediaan jadwal |
| `/api/room-bookings` | Pembuatan booking ruangan per slot 1 jam (dengan *Idempotency-Key*), daftar, detail, pembatalan |
| `/api/item-categories`, `/api/items`, `/api/item-units` | Katalog barang & unit fisik, status arsip/unarchive, **Safe Hard Delete** (`DELETE /api/items/:id`), stok & ketersediaan real-time (`totalUnits`, `availableUnits`, `borrowedNowUnits`, `availableNowUnits`). Field `description` & `specifications` barang sudah dihapus dari API sementara kolom DB dipertahankan nullable |
| `/api/item-borrowings` | Peminjaman barang per unit, pengembalian, dan pembatalan |
| `/api/notifications`, `/api/audit-logs`, `/api/system-settings` | Notifikasi, riwayat audit admin, dan pengaturan kebijakan sistem |
| `/api/ai` (`POST /api/ai/chat`) | Asisten rekomendasi ruangan **INVOKS AI** |

### Safe Hard Delete & Optimasi Latensi
- **Safe Hard Delete (`DELETE /api/rooms/:id` & `DELETE /api/items/:id`):**
  1. Di dalam `db.transaction`, backend memeriksa riwayat peminjaman (`room_bookings`/`room_booking_slots` untuk ruangan, atau `item_borrowing_units` untuk barang).
  2. Jika sudah pernah dipinjam, penghapusan ditolak dengan HTTP `409` beserta pesan yang mengarahkan admin menggunakan fitur **Arsipkan**.
  3. Jika belum ada riwayat, relasi anak (`room_facilities` atau `item_units`) dihapus terlebih dahulu, lalu data utama (`rooms` atau `items`) dihapus.
  4. Setelah transaksi DB berhasil, foto lama di Cloudinary dibersihkan (`deleteImage`) dan aksi dicatat ke `audit_logs` (`action: "DELETE"`).
- **Optimasi Latensi Tambah/Edit Barang & Ruangan:** validasi dilakukan secara paralel (`Promise.all`), kueri update dibuat ringkas, penghapusan foto lama Cloudinary dijalankan non-blocking setelah transaksi DB sukses, serta tanpa re-encoding gambar paksa.

### Catatan Singkat INVOKS AI (`src/modules/ai/`)
- Mendukung mode `form` dan `text` dengan `draft` percakapan untuk *slot-filling* bertahap (`participantCount`, `date`, `startTime`, `endTime`, `activityType`, `facilities`).
- Menggunakan mode **Gemini-First dengan Safe Fallback**: seluruh pesan teks pengguna diproses melalui Gemini API terlebih dahulu untuk ekstraksi intent/parameter (`parseUserTextRequest`) maupun pembuatan penjelasan (`explainRooms`).
- Apabila Gemini API gagal, *timeout*, atau tidak tersedia, sistem otomatis beralih ke deteksi intent & parser heuristik lokal serta template penjelasan deterministik, dengan tetap menjaga batas kuota harian (`429`) dan proteksi *anti-prompt-injection*.
