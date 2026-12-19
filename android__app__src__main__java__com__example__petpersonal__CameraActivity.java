package com.example.petpersonal;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.util.DisplayMetrics;
import android.hardware.Camera;
import android.os.Bundle;
import android.view.Gravity;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.util.List;

/**
 * 应用内拍照页。系统相机路线在部分厂商手机上不回传照片（连续四次真机失败），
 * 改为应用自己打开摄像头：取景、拍照、重拍、确认都在本页完成，
 * 确认后照片写入应用缓存文件，由 MainActivity 读回加水印存档。
 * 用 Camera1 接口：代码短、行为一致，OPPO 等厂商机兼容性好。
 */
public class CameraActivity extends Activity implements SurfaceHolder.Callback {
    public static final String EXTRA_PET_NAME = "pet_name";
    public static final String PHOTO_FILE = "inapp_photo.jpg";

    private Camera camera;
    private int cameraId = -1;
    private SurfaceView preview;
    private ImageView shotView;
    private TextView hint;
    private TextView shootBtn, cancelBtn, retakeBtn, useBtn;
    private int previewW = 0, previewH = 0;
    private byte[] shotBytes;
    private boolean previewing = false;
    private boolean surfaceReady = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // 全屏取景：藏状态栏/导航栏，画面铺满整块屏幕，和系统相机一样
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN,
                WindowManager.LayoutParams.FLAG_FULLSCREEN);
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }
        hideSystemBars();
        String petName = getIntent() != null
                ? getIntent().getStringExtra(EXTRA_PET_NAME) : null;

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        preview = new SurfaceView(this);
        preview.getHolder().addCallback(this);
        root.addView(preview, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER));

        shotView = new ImageView(this);
        shotView.setScaleType(ImageView.ScaleType.CENTER_CROP);
        shotView.setVisibility(View.GONE);
        root.addView(shotView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        hint = new TextView(this);
        hint.setText(petName != null && !petName.isEmpty()
                ? "给“" + petName + "”拍照 · 自动加水印存档"
                : "拍照后自动加水印存进宠物档案");
        hint.setTextColor(Color.WHITE);
        hint.setTextSize(14);
        hint.setGravity(Gravity.CENTER);
        hint.setBackground(pillBg(0x55000000));
        int hp = dp(16), vp = dp(8);
        hint.setPadding(hp, vp, hp, vp);
        FrameLayout.LayoutParams hintLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        hintLp.topMargin = dp(28);
        root.addView(hint, hintLp);

        // 底部控制区：透明渐变压在取景上，圆形快门居中，取消在左，和系统相机一致
        FrameLayout bar = new FrameLayout(this);
        GradientDrawable grad = new GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{0x00000000, 0x99000000});
        bar.setBackground(grad);
        int barH = dp(150);

        cancelBtn = sideButton("取消");
        FrameLayout.LayoutParams cancelLp = new FrameLayout.LayoutParams(
                dp(76), dp(48), Gravity.BOTTOM | Gravity.START);
        cancelLp.leftMargin = dp(20);
        cancelLp.bottomMargin = dp(44);
        bar.addView(cancelBtn, cancelLp);

        shootBtn = new TextView(this);
        shootBtn.setBackground(shutterBg());
        shootBtn.setContentDescription("拍照");
        FrameLayout.LayoutParams shootLp = new FrameLayout.LayoutParams(
                dp(76), dp(76), Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        shootLp.bottomMargin = dp(34);
        bar.addView(shootBtn, shootLp);

        retakeBtn = sideButton("重拍");
        FrameLayout.LayoutParams retakeLp = new FrameLayout.LayoutParams(
                dp(76), dp(48), Gravity.BOTTOM | Gravity.START);
        retakeLp.leftMargin = dp(20);
        retakeLp.bottomMargin = dp(44);
        retakeBtn.setVisibility(View.GONE);
        bar.addView(retakeBtn, retakeLp);

        useBtn = new TextView(this);
        useBtn.setText("✓");
        useBtn.setTextColor(Color.WHITE);
        useBtn.setTextSize(30);
        useBtn.setGravity(Gravity.CENTER);
        useBtn.setBackground(circleBg(0xFF0E9F5A));
        useBtn.setContentDescription("用这张");
        FrameLayout.LayoutParams useLp = new FrameLayout.LayoutParams(
                dp(64), dp(64), Gravity.BOTTOM | Gravity.END);
        useLp.rightMargin = dp(28);
        useLp.bottomMargin = dp(40);
        useBtn.setVisibility(View.GONE);
        bar.addView(useBtn, useLp);

        // 预览态中间提示“用这张”在右下对勾
        FrameLayout.LayoutParams barLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, barH, Gravity.BOTTOM);
        root.addView(bar, barLp);

        setContentView(root);

        cancelBtn.setOnClickListener(v -> {
            setResult(RESULT_CANCELED);
            finish();
        });
        shootBtn.setOnClickListener(v -> shoot());
        retakeBtn.setOnClickListener(v -> retake());
        useBtn.setOnClickListener(v -> confirmShot());
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void hideSystemBars() {
        View decor = getWindow().getDecorView();
        decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    private GradientDrawable pillBg(int color) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(20));
        return d;
    }

    private GradientDrawable circleBg(int color) {
        GradientDrawable d = new GradientDrawable();
        d.setShape(GradientDrawable.OVAL);
        d.setColor(color);
        return d;
    }

    /** 系统相机式快门：白圈外环 + 白色实心圆。 */
    private android.graphics.drawable.LayerDrawable shutterBg() {
        GradientDrawable ring = new GradientDrawable();
        ring.setShape(GradientDrawable.OVAL);
        ring.setColor(Color.TRANSPARENT);
        ring.setStroke(dp(4), Color.WHITE);
        GradientDrawable inner = new GradientDrawable();
        inner.setShape(GradientDrawable.OVAL);
        inner.setColor(Color.WHITE);
        android.graphics.drawable.LayerDrawable ld =
                new android.graphics.drawable.LayerDrawable(
                        new android.graphics.drawable.Drawable[]{ring, inner});
        int inset = dp(7);
        ld.setLayerInset(1, inset, inset, inset, inset);
        return ld;
    }

    private TextView sideButton(String text) {
        TextView b = new TextView(this);
        b.setText(text);
        b.setTextColor(Color.WHITE);
        b.setTextSize(16);
        b.setGravity(Gravity.CENTER);
        b.setBackground(pillBg(0x55000000));
        return b;
    }

    /** 取景按屏幕比例裁切铺满：SurfaceView 放大到盖住整屏，超出部分裁掉，不留黑边不拉伸。 */
    private void fitPreviewToScreen() {
        if (previewW <= 0 || previewH <= 0) return;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int sw = dm.widthPixels, sh = dm.heightPixels;
        // 竖屏下预览帧宽高互换
        double frameRatio = (double) previewH / previewW; // 宽/高
        double screenRatio = (double) sw / sh;
        int w, h;
        if (frameRatio > screenRatio) {
            h = sh;
            w = (int) Math.round(sh * frameRatio);
        } else {
            w = sw;
            h = (int) Math.round(sw / frameRatio);
        }
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(w, h, Gravity.CENTER);
        preview.setLayoutParams(lp);
    }

    // ===== 摄像头开关 =====

    private void openCamera() {
        if (camera != null || !surfaceReady) return;
        try {
            cameraId = findBackCamera();
            camera = Camera.open(cameraId);
            configureCamera();
            camera.setPreviewDisplay(preview.getHolder());
            camera.startPreview();
            previewing = true;
        } catch (Exception e) {
            releaseCamera();
            Toast.makeText(this, "摄像头打不开，可能被其他应用占用", Toast.LENGTH_LONG).show();
            setResult(RESULT_CANCELED);
            finish();
        }
    }

    private int findBackCamera() {
        int count = Camera.getNumberOfCameras();
        Camera.CameraInfo info = new Camera.CameraInfo();
        for (int i = 0; i < count; i++) {
            Camera.getCameraInfo(i, info);
            if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) return i;
        }
        return 0;
    }

    private void configureCamera() {
        Camera.Parameters params = camera.getParameters();
        DisplayMetrics dm = getResources().getDisplayMetrics();
        double screenRatio = (double) Math.max(dm.widthPixels, dm.heightPixels)
                / Math.min(dm.widthPixels, dm.heightPixels);
        // 照片尺寸：优先选比例最接近屏幕（铺满不裁太多）、宽度不超过2560的最大档
        Camera.Size bestPic = null;
        double bestScore = Double.MAX_VALUE;
        for (Camera.Size sz : params.getSupportedPictureSizes()) {
            if (sz.width > 2560) continue;
            double ratio = (double) sz.width / sz.height;
            double score = Math.abs(ratio - screenRatio) * 10000 - sz.width;
            if (score < bestScore) { bestScore = score; bestPic = sz; }
        }
        if (bestPic == null) {
            for (Camera.Size sz : params.getSupportedPictureSizes()) {
                if (bestPic == null || sz.width < bestPic.width) bestPic = sz;
            }
        }
        if (bestPic != null) params.setPictureSize(bestPic.width, bestPic.height);
        // 预览尺寸：比例接近屏幕且尽量大，取景铺满整屏
        Camera.Size bestPrev = null;
        bestScore = Double.MAX_VALUE;
        for (Camera.Size sz : params.getSupportedPreviewSizes()) {
            double ratio = (double) sz.width / sz.height;
            double score = Math.abs(ratio - screenRatio) * 10000 - sz.width;
            if (score < bestScore) { bestScore = score; bestPrev = sz; }
        }
        if (bestPrev != null) {
            params.setPreviewSize(bestPrev.width, bestPrev.height);
            previewW = bestPrev.width;
            previewH = bestPrev.height;
        }
        List<String> focus = params.getSupportedFocusModes();
        if (focus != null && focus.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
            params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
        } else if (focus != null && focus.contains(Camera.Parameters.FOCUS_MODE_AUTO)) {
            params.setFocusMode(Camera.Parameters.FOCUS_MODE_AUTO);
        }
        params.setJpegQuality(90);
        camera.setParameters(params);
        camera.setDisplayOrientation(displayOrientation());
        fitPreviewToScreen();
    }

    /** 后置摄像头预览/照片需旋转的角度（本页锁定竖屏）。 */
    private int displayOrientation() {
        Camera.CameraInfo info = new Camera.CameraInfo();
        Camera.getCameraInfo(cameraId, info);
        int rotation = getWindowManager().getDefaultDisplay().getRotation();
        int degrees = 0;
        switch (rotation) {
            case Surface.ROTATION_90: degrees = 90; break;
            case Surface.ROTATION_180: degrees = 180; break;
            case Surface.ROTATION_270: degrees = 270; break;
            default: degrees = 0;
        }
        return (info.orientation - degrees + 360) % 360;
    }

    private void releaseCamera() {
        if (camera != null) {
            try { camera.stopPreview(); } catch (Exception ignored) {}
            camera.release();
            camera = null;
        }
        previewing = false;
    }

    // ===== 拍照 / 重拍 / 确认 =====

    private void shoot() {
        if (camera == null || !previewing) return;
        shootBtn.setEnabled(false);
        try {
            camera.takePicture(null, null, (data, cam) -> {
                previewing = false;
                shootBtn.setEnabled(true);
                if (data == null || data.length == 0) {
                    Toast.makeText(this, "没拍上，再试一次", Toast.LENGTH_SHORT).show();
                    restartPreview();
                    return;
                }
                shotBytes = data;
                Bitmap bmp = decodeShot(data, 1080);
                if (bmp == null) {
                    Toast.makeText(this, "照片读取失败，再拍一张", Toast.LENGTH_SHORT).show();
                    shotBytes = null;
                    restartPreview();
                    return;
                }
                shotView.setImageBitmap(bmp);
                shotView.setVisibility(View.VISIBLE);
                preview.setVisibility(View.INVISIBLE);
                cancelBtn.setVisibility(View.GONE);
                shootBtn.setVisibility(View.GONE);
                retakeBtn.setVisibility(View.VISIBLE);
                useBtn.setVisibility(View.VISIBLE);
                hint.setText("这张可以吗？右下对勾用这张，左下重拍");
            });
        } catch (Exception e) {
            shootBtn.setEnabled(true);
            Toast.makeText(this, "拍照失败，再试一次", Toast.LENGTH_SHORT).show();
            restartPreview();
        }
    }

    private void restartPreview() {
        try {
            if (camera != null) {
                camera.startPreview();
                previewing = true;
            }
        } catch (Exception ignored) {}
    }

    private void retake() {
        shotBytes = null;
        shotView.setImageBitmap(null);
        shotView.setVisibility(View.GONE);
        preview.setVisibility(View.VISIBLE);
        cancelBtn.setVisibility(View.VISIBLE);
        shootBtn.setVisibility(View.VISIBLE);
        retakeBtn.setVisibility(View.GONE);
        useBtn.setVisibility(View.GONE);
        hint.setText("重新对准宠物，再拍一张");
        // 切后台回来摄像头可能已被释放，表面还在就直接重开
        if (camera == null) openCamera(); else restartPreview();
    }

    private void confirmShot() {
        if (shotBytes == null) { retake(); return; }
        useBtn.setEnabled(false);
        new Thread(() -> {
            boolean ok = false;
            try {
                Bitmap bmp = decodeShot(shotBytes, 1600);
                if (bmp != null) {
                    File out = new File(getCacheDir(), PHOTO_FILE);
                    try (FileOutputStream fos = new FileOutputStream(out)) {
                        ok = bmp.compress(Bitmap.CompressFormat.JPEG, 88, fos);
                    }
                    ok = ok && out.length() > 0;
                }
            } catch (Exception ignored) {}
            final boolean success = ok;
            runOnUiThread(() -> {
                if (success) {
                    setResult(RESULT_OK);
                    finish();
                } else {
                    useBtn.setEnabled(true);
                    Toast.makeText(this, "照片保存失败，再拍一张", Toast.LENGTH_LONG).show();
                    retake();
                }
            });
        }).start();
    }

    /** 解码拍摄字节并转正；maxSide 限制最长边，预览小图、存档大图共用。 */
    private Bitmap decodeShot(byte[] data, int maxSide) {
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(data, 0, data.length, bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
            int sample = 1;
            while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide) {
                sample *= 2;
            }
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            Bitmap bmp = BitmapFactory.decodeByteArray(data, 0, data.length, opts);
            if (bmp == null) return null;
            int rotate = displayOrientation();
            if (rotate != 0) {
                Matrix m = new Matrix();
                m.postRotate(rotate);
                bmp = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
            }
            int max = Math.max(bmp.getWidth(), bmp.getHeight());
            if (max > maxSide) {
                float sc = (float) maxSide / max;
                bmp = Bitmap.createScaledBitmap(bmp,
                        Math.max(1, Math.round(bmp.getWidth() * sc)),
                        Math.max(1, Math.round(bmp.getHeight() * sc)), true);
            }
            return bmp;
        } catch (Exception e) {
            return null;
        }
    }

    // ===== 生命周期 =====

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        surfaceReady = true;
        if (shotBytes == null) openCamera();
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        if (camera != null && previewing) {
            try {
                camera.stopPreview();
                camera.setPreviewDisplay(holder);
                camera.setDisplayOrientation(displayOrientation());
                camera.startPreview();
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        surfaceReady = false;
        releaseCamera();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (surfaceReady && shotBytes == null) openCamera();
    }

    @Override
    protected void onPause() {
        releaseCamera();
        super.onPause();
    }
}
