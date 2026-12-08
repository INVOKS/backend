import express from "express";
import cors from "cors";
import authRoutes from "./routes/auth.routes.js";
import buildingRoutes from "./routes/building.routes.js";
import facilityRoutes from "./routes/facility.routes.js";
import roomRoutes from "./routes/room.routes.js";
import roomBookingRoutes from "./routes/room-booking.routes.js";
import itemCategoryRoutes from "./routes/item-category.routes.js";
import itemRoutes from "./routes/item.routes.js";
import itemUnitRoutes from "./routes/item-unit.routes.js";
import itemBorrowingRoutes from "./routes/item-borrowing.routes.js";
import notificationRoutes from "./routes/notification.routes.js";
import profileRoutes from "./routes/profile.routes.js";
import auditLogRoutes from "./routes/audit-log.routes.js";
import systemSettingRoutes from "./routes/system-setting.routes.js";
import homeRoutes from "./routes/home.routes.js";
import aiRoutes from "./modules/ai/ai.routes.js";
import { errorHandler } from "./middlewares/error.middleware.js";
import { sendSuccess } from "./utils/response.js";

const app = express();

const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  : null;

// Konfigurasi CORS lengkap untuk Web Browser, Flutter Web, Mobile, dan API clients
app.use(
  cors({
    origin: (origin, callback) => {
      // Izinkan jika tanpa origin (mobile apps, Postman/curl)
      if (!origin) {
        callback(null, true);
        return;
      }

      const isDevLocalOrigin =
        process.env.NODE_ENV !== "production" &&
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

      if (
        isDevLocalOrigin ||
        (allowedOrigins !== null &&
          (allowedOrigins.includes("*") || allowedOrigins.includes(origin)))
      ) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Authorization", "Content-Type", "Idempotency-Key"],
  })
);

app.use(express.json());

// Request logger untuk monitoring lalu lintas request secara real-time
app.use((req, _res, next) => {
  const timestamp = new Date().toTimeString().split(" ")[0] || "";
  console.log(`[${timestamp}] ${req.method} ${req.originalUrl}`);
  next();
});

// Rute root (/) untuk mengecek server langsung dari browser
app.get("/", (_req, res) => {
  sendSuccess(res, {
    message: "Selamat datang di INVOKS API!",
    data: { health: "/api/health" },
  });
});

// Health check endpoint sesuai dokumentasi INVOKS
app.get("/api/health", (_req, res) => {
  sendSuccess(res, {
    message: "INVOKS API is running!",
  });
});

// Rute API
app.use("/api/auth", authRoutes);
app.use("/api/buildings", buildingRoutes);
app.use("/api/facilities", facilityRoutes);
app.use("/api/rooms", roomRoutes);
app.use("/api/room-bookings", roomBookingRoutes);
app.use("/api/item-categories", itemCategoryRoutes);
app.use("/api/items", itemRoutes);
app.use("/api/item-units", itemUnitRoutes);
app.use("/api/item-borrowings", itemBorrowingRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/audit-logs", auditLogRoutes);
app.use("/api/system-settings", systemSettingRoutes);
app.use("/api/home", homeRoutes);
app.use("/api/ai", aiRoutes);

// Error handler diletakkan paling bawah setelah seluruh rute
app.use(errorHandler);

export default app;
