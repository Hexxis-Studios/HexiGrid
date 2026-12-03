package app.hexigrid.mobile;

import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;
import java.util.HashMap;
import java.util.Map;

/** One in-memory, one-turn handoff to the explicitly selected Android AI app. */
final class AndroidAgentAppBridgeState {
    static final String META_AI_PACKAGE = "com.facebook.aura";
    static final String ILANDS_PACKAGE = "ai.ilands.app";
    static final String RESULT_ACTION = "app.hexigrid.mobile.AGENT_APP_BRIDGE_RESULT";
    static final String INPUT_ID = "hatch-message-input";
    static final String SEND_ID = "hatch-send-button";
    private static Request current;

    private AndroidAgentAppBridgeState() {}

    static synchronized Request begin(String id, String packageName, String prompt) {
        if (current != null) throw new IllegalStateException("Another phone-app reply is still running.");
        if (!META_AI_PACKAGE.equals(packageName)) throw new IllegalArgumentException("This phone app is not supported yet.");
        current = new Request(id, packageName, prompt, "", false);
        return current;
    }

    static synchronized Request beginIlandsMessage(String id, String agentName, String prompt) {
        if (current != null) throw new IllegalStateException("Another phone-app action is still running.");
        if (agentName == null || agentName.trim().isEmpty() || agentName.length() > 120) throw new IllegalArgumentException("A native iLands agent name is required.");
        current = new Request(id, ILANDS_PACKAGE, prompt, agentName.trim(), true);
        return current;
    }

    static synchronized Request current() { return current; }

    static synchronized boolean prepareSend(String id, Map<String, Integer> baseline) {
        if (current == null || !current.id.equals(id) || current.sentAt != 0 || current.sendPrepared) return false;
        current.baselineCounts = new HashMap<>(baseline);
        current.sendPrepared = true;
        return true;
    }

    static synchronized boolean markSent(String id) {
        if (current == null || !current.id.equals(id) || !current.sendPrepared || current.sentAt != 0) return false;
        current.sentAt = SystemClock.elapsedRealtime();
        return true;
    }

    static synchronized boolean observe(String id, String text, long now) {
        if (current == null || !current.id.equals(id)) return false;
        if (!text.equals(current.candidate)) {
            current.candidate = text;
            current.candidateSince = now;
            return false;
        }
        return current.sentAt > 0 && now - current.sentAt >= 1800 && now - current.candidateSince >= 2200;
    }

    static void finish(Context context, String id, String content, String error) {
        synchronized (AndroidAgentAppBridgeState.class) {
            if (current == null || !current.id.equals(id)) return;
            current = null;
        }
        Intent result = new Intent(RESULT_ACTION).setPackage(context.getPackageName())
            .putExtra("requestId", id)
            .putExtra("content", content == null ? "" : content)
            .putExtra("error", error == null ? "" : error);
        context.sendBroadcast(result);
    }

    static final class Request {
        final String id;
        final String packageName;
        final String prompt;
        final String agentName;
        final boolean ilandsMessage;
        final long createdAt = SystemClock.elapsedRealtime();
        Map<String, Integer> baselineCounts = new HashMap<>();
        boolean sendPrepared;
        int navigationStage;
        long preparedAt;
        long sentAt;
        long candidateSince;
        String candidate = "";

        Request(String id, String packageName, String prompt, String agentName, boolean ilandsMessage) {
            this.id = id;
            this.packageName = packageName;
            this.prompt = prompt;
            this.agentName = agentName;
            this.ilandsMessage = ilandsMessage;
        }
    }
}
