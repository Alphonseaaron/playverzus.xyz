package xyz.playverzus.playverzus_v2

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.Base64
import java.io.ByteArrayOutputStream
import kotlin.math.min

/**
 * Foreground MediaProjection service capturing periodic compressed viewport frames
 * every ~4 seconds while a competitive match is LIVE on Android.
 */
class MatchCaptureService : Service() {
    companion object {
        const val CHANNEL_ID = "playverzus_live_match"
        const val NOTIFICATION_ID = 9001
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"
        const val EXTRA_GAME_TITLE = "game_title"
        const val EXTRA_ROOM_CODE = "room_code"

        @Volatile
        var latestFrameBase64: String? = null
    }

    private var handlerThread: HandlerThread? = null
    private var captureHandler: Handler? = null
    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var lastEncodedAtMs = 0L

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            stopSelf()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val gameTitle = intent?.getStringExtra(EXTRA_GAME_TITLE) ?: "Live Match"
        val roomCode = intent?.getStringExtra(EXTRA_ROOM_CODE) ?: "LIVE"
        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
            ?: Activity.RESULT_CANCELED

        @Suppress("DEPRECATION")
        val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA)
        }

        val notif = buildForegroundNotification(
            "playverzus.xyz Live · $gameTitle ($roomCode)",
            "Score verification active in background. Play normally — payout runs automatically."
        )

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notif,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notif)
        }

        if (resultCode != Activity.RESULT_OK || resultData == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        startProjectionPipeline(resultCode, resultData)
        return START_NOT_STICKY
    }

    private fun startProjectionPipeline(resultCode: Int, data: Intent) {
        teardownProjection()
        latestFrameBase64 = null

        val thread = HandlerThread("PvzMediaProjection").apply { start() }
        val handler = Handler(thread.looper)
        handlerThread = thread
        captureHandler = handler

        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val projection = mpm.getMediaProjection(resultCode, data) ?: run {
            stopSelf()
            return
        }
        mediaProjection = projection
        projection.registerCallback(projectionCallback, handler)

        val metrics = resources.displayMetrics
        val maxDim = 1280f
        val scale = min(1f, maxDim / maxOf(metrics.widthPixels, metrics.heightPixels).coerceAtLeast(1))
        val capW = (metrics.widthPixels * scale).toInt().coerceAtLeast(320)
        val capH = (metrics.heightPixels * scale).toInt().coerceAtLeast(240)
        val density = metrics.densityDpi.coerceAtLeast(160)

        val reader = ImageReader.newInstance(capW, capH, PixelFormat.RGBA_8888, 2)
        imageReader = reader

        reader.setOnImageAvailableListener({ r ->
            val img = r.acquireLatestImage() ?: return@setOnImageAvailableListener
            try {
                val now = System.currentTimeMillis()
                if (now - lastEncodedAtMs < 4000L) {
                    return@setOnImageAvailableListener
                }
                lastEncodedAtMs = now

                val plane = img.planes.firstOrNull() ?: return@setOnImageAvailableListener
                val buffer = plane.buffer
                val pixelStride = plane.pixelStride.coerceAtLeast(4)
                val rowStride = plane.rowStride
                val rowPadding = (rowStride - pixelStride * capW).coerceAtLeast(0)
                val paddedW = capW + rowPadding / pixelStride

                val padded = Bitmap.createBitmap(paddedW, capH, Bitmap.Config.ARGB_8888)
                padded.copyPixelsFromBuffer(buffer)
                val cropped = Bitmap.createBitmap(padded, 0, 0, capW, capH)
                padded.recycle()

                val out = ByteArrayOutputStream()
                cropped.compress(Bitmap.CompressFormat.JPEG, 78, out)
                cropped.recycle()

                latestFrameBase64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            } catch (_: Exception) {
                // Skip transient frame errors
            } finally {
                img.close()
            }
        }, handler)

        virtualDisplay = projection.createVirtualDisplay(
            "PlayverzusLiveCapture",
            capW,
            capH,
            density,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface,
            null,
            handler
        )
    }

    private fun buildForegroundNotification(title: String, body: String): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "Playverzus Live Match Updates",
                NotificationManager.IMPORTANCE_HIGH
            )
            nm.createNotificationChannel(ch)
        }

        val returnIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val pi = returnIntent?.let { PendingIntent.getActivity(this, 0, it, pendingFlags) }

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        builder
            .setContentTitle(title)
            .setContentText(body)
            .setSmallIcon(applicationInfo.icon)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
        if (pi != null) builder.setContentIntent(pi)
        return builder.build()
    }

    private fun teardownProjection() {
        try {
            virtualDisplay?.release()
        } catch (_: Exception) {}
        virtualDisplay = null

        try {
            imageReader?.close()
        } catch (_: Exception) {}
        imageReader = null

        try {
            mediaProjection?.unregisterCallback(projectionCallback)
            mediaProjection?.stop()
        } catch (_: Exception) {}
        mediaProjection = null

        try {
            handlerThread?.quitSafely()
        } catch (_: Exception) {}
        handlerThread = null
        captureHandler = null
    }

    override fun onDestroy() {
        latestFrameBase64 = null
        teardownProjection()
        super.onDestroy()
    }
}
