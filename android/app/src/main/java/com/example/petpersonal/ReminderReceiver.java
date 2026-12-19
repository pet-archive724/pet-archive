package com.example.petpersonal;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/**
 * 到期提醒的本地通知：页面把要提醒的事项（标题/内容/时间）交给原生层，
 * 原生层用 AlarmManager 排闹钟，到点发系统通知。锁屏可见，点开进提醒页。
 * 用的是非精确闹钟（setAndAllowWhileIdle），不申请精确闹钟权限，
 * 所以不承诺准时，省电模式下可能延迟；应用内提醒仍是兜底。
 * 排期存 SharedPreferences，重启手机后靠开机广播恢复。
 */
public class ReminderReceiver extends BroadcastReceiver {
    static final String ACTION_FIRE = "com.example.petpersonal.REMINDER_FIRE";
    private static final String PREFS = "pet_reminders";
    private static final String KEY_SCHEDULE = "schedule";
    private static final String KEY_FIRED = "fired";
    private static final String CHANNEL_ID = "pet_reminders";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? "" : intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            rescheduleStored(context);
            return;
        }
        if (!ACTION_FIRE.equals(action)) return;
        String id = intent.getStringExtra("id");
        String title = intent.getStringExtra("title");
        String text = intent.getStringExtra("text");
        if (title == null) title = "宠物档案提醒";
        if (text == null) text = "";
        markFired(context, id);
        postNotification(context, id, title, text);
    }

    private void postNotification(Context context, String id, String title, String text) {
        NotificationManager nm = (NotificationManager)
                context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "到期提醒", NotificationManager.IMPORTANCE_DEFAULT);
            channel.setDescription("疫苗、驱虫、喂药、复诊、粮库存到期提醒");
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(channel);
        }
        Intent open = new Intent(context, MainActivity.class);
        open.putExtra("open_tab", "remind");
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                context, requestCode(id), open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(context, CHANNEL_ID)
                : new Notification.Builder(context);
        Notification notification = builder
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(contentIntent)
                .setAutoCancel(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .build();
        try {
            nm.notify(requestCode(id), notification);
        } catch (Exception ignored) {
            // 没通知权限时系统会丢弃，不崩溃即可
        }
    }

    private static int requestCode(String id) {
        return id == null ? 1 : (id.hashCode() & 0x7fffffff);
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static Set<String> firedSet(Context context) {
        Set<String> set = prefs(context).getStringSet(KEY_FIRED, null);
        return set == null ? new HashSet<>() : new HashSet<>(set);
    }

    private static void markFired(Context context, String id) {
        if (id == null) return;
        Set<String> set = firedSet(context);
        set.add(id);
        // 只留最近一批，防止无限增长（旧提醒的编号不会再出现）
        while (set.size() > 300) {
            String first = set.iterator().next();
            set.remove(first);
        }
        prefs(context).edit().putStringSet(KEY_FIRED, set).apply();
    }

    /**
     * 页面传入排期 JSON 数组：[{id,title,text,at}]，at 为毫秒时间戳。
     * 先取消旧排期再排新的；已到点但没通知过的，排到 1 分钟后补发一次，
     * 通知过的（fired 里有）不再重复。返回实际排上的条数。
     */
    static synchronized int schedule(Context context, String json) {
        JSONArray arr;
        try {
            arr = new JSONArray(json == null ? "[]" : json);
        } catch (Exception e) {
            return -1;
        }
        cancelStoredAlarms(context);
        prefs(context).edit().putString(KEY_SCHEDULE, arr.toString()).apply();
        return applySchedule(context, arr);
    }

    static synchronized void cancelAll(Context context) {
        cancelStoredAlarms(context);
        prefs(context).edit().remove(KEY_SCHEDULE).apply();
    }

    /** 开机后恢复排期。 */
    static synchronized void rescheduleStored(Context context) {
        String raw = prefs(context).getString(KEY_SCHEDULE, "");
        if (raw == null || raw.isEmpty()) return;
        try {
            applySchedule(context, new JSONArray(raw));
        } catch (Exception ignored) {
        }
    }

    private static int applySchedule(Context context, JSONArray arr) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return 0;
        Set<String> fired = firedSet(context);
        long now = System.currentTimeMillis();
        int count = 0;
        for (int i = 0; i < arr.length() && count < 60; i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null) continue;
            String id = o.optString("id", "");
            long at = o.optLong("at", 0);
            if (id.isEmpty() || at <= 0) continue;
            if (at <= now) {
                if (fired.contains(id)) continue; // 已通知过，不重复
                at = now + 60_000; // 已到期还没通知，补发一次
            }
            Intent intent = new Intent(context, ReminderReceiver.class);
            intent.setAction(ACTION_FIRE);
            intent.putExtra("id", id);
            intent.putExtra("title", o.optString("title", "宠物档案提醒"));
            intent.putExtra("text", o.optString("text", ""));
            PendingIntent pi = PendingIntent.getBroadcast(
                    context, requestCode(id), intent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                count++;
            } catch (Exception ignored) {
            }
        }
        return count;
    }

    private static void cancelStoredAlarms(Context context) {
        String raw = prefs(context).getString(KEY_SCHEDULE, "");
        if (raw == null || raw.isEmpty()) return;
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                String id = o.optString("id", "");
                if (id.isEmpty()) continue;
                Intent intent = new Intent(context, ReminderReceiver.class);
                intent.setAction(ACTION_FIRE);
                PendingIntent pi = PendingIntent.getBroadcast(
                        context, requestCode(id), intent,
                        PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
                if (pi != null) {
                    am.cancel(pi);
                    pi.cancel();
                }
            }
        } catch (Exception ignored) {
        }
    }
}
