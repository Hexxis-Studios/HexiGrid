package app.hexigrid.mobile;

import android.accessibilityservice.AccessibilityService;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Handles one explicit Meta AI turn or iLands wake; ignores other screens and idle events. */
public final class MetaAiAccessibilityService extends AccessibilityService {
    private static final long TIMEOUT_MS = 20_000;
    private static final long POLL_MS = 450;
    private static volatile MetaAiAccessibilityService instance;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable poll = this::pollTurn;

    @Override public void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
        AndroidAgentAppBridgePlugin.setServiceConnected(true);
        handler.post(poll);
    }

    static boolean requestPending() {
        MetaAiAccessibilityService service = instance;
        if (service == null) return false;
        service.handler.removeCallbacks(service.poll);
        return service.handler.post(service.poll);
    }

    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        AndroidAgentAppBridgeState.Request request = AndroidAgentAppBridgeState.current();
        if (event == null || event.getPackageName() == null || request == null ||
                !request.packageName.contentEquals(event.getPackageName())) return;
        handler.removeCallbacks(poll);
        handler.post(poll);
    }

    @Override public void onInterrupt() {
        handler.removeCallbacks(poll);
        AndroidAgentAppBridgeState.Request request = AndroidAgentAppBridgeState.current();
        if (request != null) AndroidAgentAppBridgeState.finish(this, request.id, "", "The phone app connection was interrupted.");
    }

    @Override public void onDestroy() {
        if (instance == this) {
            instance = null;
            AndroidAgentAppBridgePlugin.setServiceConnected(false);
            onInterrupt();
        } else handler.removeCallbacks(poll);
        super.onDestroy();
    }

    private void pollTurn() {
        AndroidAgentAppBridgeState.Request request = AndroidAgentAppBridgeState.current();
        if (request == null) return;
        long now = android.os.SystemClock.elapsedRealtime();
        if (now - request.createdAt > TIMEOUT_MS) {
            finish(request, request.ilandsMessage
                ? "HexiGrid could not confirm the message in the selected iLands chat. The signed Link message remains queued."
                : request.sentAt == 0
                    ? "HexiGrid opened Meta AI, but could not send the prepared message. No reply was delivered."
                    : "HexiGrid activated Meta AI's send control, but no reply returned before the wait timed out.", "");
            return;
        }
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null || root.getPackageName() == null || !request.packageName.contentEquals(root.getPackageName())) {
            handler.postDelayed(poll, POLL_MS);
            return;
        }
        if (request.ilandsMessage) {
            if (request.sentAt == 0) {
                if (!submitIlandsMessage(root, request)) handler.postDelayed(poll, POLL_MS);
                return;
            }
            if (messageObserved(root, request)) {
                finish(request, "", "Message observed in the selected iLands chat.");
                return;
            }
            handler.postDelayed(poll, POLL_MS);
            return;
        }
        if (request.sentAt == 0) {
            if (!submitPrompt(root, request)) handler.postDelayed(poll, POLL_MS);
            return;
        }

        List<String> texts = new ArrayList<>();
        collectText(root, texts, 0);
        boolean generating = false;
        for (String value : texts) if (isGenerationIndicator(normalize(value))) generating = true;
        String reply = MetaAiReplyDetector.firstNewReply(texts, request.prompt, request.baselineCounts, generating);
        if (reply.length() >= 2 && !generating && AndroidAgentAppBridgeState.observe(request.id, reply, now)) {
            finish(request, "", reply);
            return;
        }
        handler.postDelayed(poll, POLL_MS);
    }

    private boolean submitIlandsMessage(AccessibilityNodeInfo root, AndroidAgentAppBridgeState.Request request) {
        if (!hasExactText(root, request.agentName, 0)) {
            if (request.navigationStage == 0) {
                AccessibilityNodeInfo homeTab = findById(root, "tab-iland", 0);
                if (homeTab != null && homeTab.isVisibleToUser() && homeTab.isEnabled() && homeTab.isClickable() &&
                        homeTab.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    request.navigationStage = 1;
                    return false;
                }
                request.navigationStage = 1;
            }
            if (request.navigationStage == 1) {
                AccessibilityNodeInfo chatEntry = findById(root, "home-chat-entry", 0);
                if (chatEntry != null && chatEntry.isVisibleToUser() && chatEntry.isEnabled() && chatEntry.isClickable() &&
                        chatEntry.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    request.navigationStage = 2;
                }
            }
            return false;
        }
        AccessibilityNodeInfo input = findById(root, "chat-input", 0);
        if (input == null || !input.isVisibleToUser() || !input.isEditable()) return false;
        AccessibilityNodeInfo send = findById(root, "send-button", 0);
        if (request.preparedAt == 0) {
            String existing = normalize(input.getText() == null ? "" : input.getText().toString());
            String emptyHint = "Say something to " + request.agentName + "...";
            String hint = android.os.Build.VERSION.SDK_INT >= 26 && input.getHintText() != null
                    ? normalize(input.getHintText().toString()) : "";
            // iLands exposes its empty-composer placeholder as both node text and hint.
            // Accept that exact pair, while continuing to preserve any real draft.
            boolean placeholderOnly = existing.equals(emptyHint) && hint.equals(emptyHint);
            if ((!existing.isEmpty() && !placeholderOnly) || (!hint.isEmpty() && !emptyHint.equals(hint))) {
                finish(request, "The selected iLands chat has a draft or is not the expected conversation. The Link message remains queued.", "");
                return true;
            }
            if (send == null || !send.isVisibleToUser() || !send.isEnabled() || !send.isClickable() ||
                    !"Voice input".equals(normalize(send.getContentDescription() == null ? "" : send.getContentDescription().toString()))) return false;
            Bundle args = new Bundle();
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, request.prompt);
            if (!input.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                finish(request, "HexiGrid could not prepare the iLands message. The signed Link message remains queued.", "");
                return true;
            }
            request.preparedAt = android.os.SystemClock.elapsedRealtime();
            handler.postDelayed(poll, POLL_MS);
            return true;
        }
        String prepared = normalize(input.getText() == null ? "" : input.getText().toString());
        if (!normalize(request.prompt).equals(prepared)) {
            if (android.os.SystemClock.elapsedRealtime() - request.preparedAt > 5_000) {
                finish(request, "The iLands message could not be verified and was not sent. The signed Link message remains queued.", "");
                return true;
            }
            return false;
        }
        String label = send == null || send.getContentDescription() == null ? "" : normalize(send.getContentDescription().toString());
        if (send == null || !send.isVisibleToUser() || !send.isEnabled() || !send.isClickable() || !"Send message".equals(label)) return false;
        if (!send.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            finish(request, "The iLands message could not be submitted. The signed Link message remains queued.", "");
            return true;
        }
        request.sentAt = android.os.SystemClock.elapsedRealtime();
        handler.postDelayed(poll, POLL_MS);
        return true;
    }

    private boolean messageObserved(AccessibilityNodeInfo root, AndroidAgentAppBridgeState.Request request) {
        String turnMarker = "[HexiGrid room turn " + request.id + "]";
        return hasExactText(root, request.agentName, 0) && hasTextOutsideComposer(root, turnMarker, 0);
    }

    private boolean hasExactText(AccessibilityNodeInfo node, String expected, int depth) {
        if (node == null || depth > 45) return false;
        CharSequence text = node.getText();
        if (node.isVisibleToUser() && text != null && expected.equals(normalize(text.toString()))) return true;
        for (int i = 0; i < node.getChildCount(); i++) if (hasExactText(node.getChild(i), expected, depth + 1)) return true;
        return false;
    }

    private boolean hasTextOutsideComposer(AccessibilityNodeInfo node, String expected, int depth) {
        if (node == null || depth > 45) return false;
        String viewId = node.getViewIdResourceName();
        CharSequence text = node.getText();
        if (node.isVisibleToUser() && (viewId == null || !(viewId.equals("chat-input") || viewId.endsWith(":id/chat-input"))) &&
                text != null && text.toString().contains(expected)) return true;
        for (int i = 0; i < node.getChildCount(); i++) if (hasTextOutsideComposer(node.getChild(i), expected, depth + 1)) return true;
        return false;
    }

    private boolean submitPrompt(AccessibilityNodeInfo root, AndroidAgentAppBridgeState.Request request) {
        AccessibilityNodeInfo input = findComposer(root, request.prompt, 0);
        if (input == null) return false;
        List<String> baselineTexts = new ArrayList<>();
        collectText(root, baselineTexts, 0);
        Map<String, Integer> baseline = new HashMap<>();
        for (String value : baselineTexts) {
            String text = normalize(value);
            if (!text.isEmpty()) baseline.merge(MetaAiReplyDetector.fingerprint(text), 1, Integer::sum);
        }
        if (!AndroidAgentAppBridgeState.prepareSend(request.id, baseline)) return true;

        AccessibilityNodeInfo send = findById(root, AndroidAgentAppBridgeState.SEND_ID, 0);
        if (send == null || !send.isVisibleToUser() || !send.isEnabled() || !send.isClickable()) send = findSendButton(root, 0);
        boolean submitted = send != null && send.isVisibleToUser() && send.isEnabled() && send.isClickable() &&
            send.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        if (!submitted) {
            finish(request, "Meta AI showed the prepared message, but its send control was unavailable.", "");
            return true;
        }
        if (!AndroidAgentAppBridgeState.markSent(request.id)) {
            finish(request, "HexiGrid could not confirm that Meta AI accepted the message.", "");
            return true;
        }
        handler.postDelayed(poll, POLL_MS);
        return true;
    }

    private AccessibilityNodeInfo findComposer(AccessibilityNodeInfo node, String prompt, int depth) {
        if (node == null || depth > 45) return null;
        String expected = normalize(prompt);
        String viewId = node.getViewIdResourceName();
        CharSequence value = node.getText();
        boolean prepared = value != null && normalize(value.toString()).equals(expected);
        if (prepared && node.isVisibleToUser() && (node.isEditable() || (viewId != null &&
                (viewId.equals(AndroidAgentAppBridgeState.INPUT_ID) || viewId.endsWith(":id/" + AndroidAgentAppBridgeState.INPUT_ID))))) return node;
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo found = findComposer(node.getChild(i), prompt, depth + 1);
            if (found != null) return found;
        }
        return null;
    }

    private AccessibilityNodeInfo findSendButton(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 45) return null;
        String viewId = node.getViewIdResourceName();
        CharSequence label = node.getContentDescription();
        if (label == null || label.toString().trim().isEmpty()) label = node.getText();
        String normalizedLabel = normalize(label == null ? "" : label.toString()).toLowerCase(Locale.ROOT);
        String normalizedId = viewId == null ? "" : viewId.toLowerCase(Locale.ROOT);
        boolean sendControl = normalizedLabel.equals("send") || normalizedLabel.equals("send message") ||
            normalizedId.endsWith(":id/send") || normalizedId.endsWith(":id/send_button") ||
            normalizedId.endsWith(":id/send-button");
        if (sendControl && node.isVisibleToUser() && node.isEnabled() && node.isClickable()) return node;
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo found = findSendButton(node.getChild(i), depth + 1);
            if (found != null) return found;
        }
        return null;
    }

    private AccessibilityNodeInfo findById(AccessibilityNodeInfo node, String id, int depth) {
        if (node == null || depth > 45) return null;
        String viewId = node.getViewIdResourceName();
        if (viewId != null && (viewId.equals(id) || viewId.endsWith(":id/" + id))) return node;
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo found = findById(node.getChild(i), id, depth + 1);
            if (found != null) return found;
        }
        return null;
    }

    private void collectText(AccessibilityNodeInfo node, List<String> result, int depth) {
        if (node == null || depth > 45 || result.size() > 800) return;
        CharSequence value = node.getText();
        CharSequence description = node.getContentDescription();
        if (node.isVisibleToUser() && value != null && !value.toString().trim().isEmpty()) result.add(value.toString());
        if (node.isVisibleToUser() && description != null && !description.toString().trim().isEmpty() &&
                (value == null || !description.toString().trim().equals(value.toString().trim()))) result.add(description.toString());
        for (int i = 0; i < node.getChildCount(); i++) collectText(node.getChild(i), result, depth + 1);
    }

    private boolean isGenerationIndicator(String value) {
        String lower = value.toLowerCase(Locale.ROOT);
        return lower.equals("stop") || lower.equals("stop generating") || lower.equals("stop response") ||
            lower.equals("cancel response");
    }

    private String normalize(String value) { return value == null ? "" : value.replaceAll("\\s+", " ").trim(); }

    private void finish(AndroidAgentAppBridgeState.Request request, String error, String content) {
        AndroidAgentAppBridgeState.finish(this, request.id, content, error);
        Intent app = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (app != null) {
            app.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            try { startActivity(app); } catch (RuntimeException ignored) { }
        }
    }
}
