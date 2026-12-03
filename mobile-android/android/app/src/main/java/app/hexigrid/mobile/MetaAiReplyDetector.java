package app.hexigrid.mobile;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Finds text newly exposed after one explicitly submitted Meta AI turn. */
final class MetaAiReplyDetector {
    private MetaAiReplyDetector() {}

    static String firstNewReply(List<String> visibleText, String prompt, Map<String, Integer> baselineCounts, boolean generating) {
        if (generating || visibleText == null || baselineCounts == null) return "";
        String normalizedPrompt = normalize(prompt);
        Map<String, Integer> currentCounts = new HashMap<>();
        for (String value : visibleText) {
            String text = normalize(value);
            if (!text.isEmpty()) currentCounts.merge(fingerprint(text), 1, Integer::sum);
        }
        for (String value : visibleText) {
            String text = normalize(value);
            if (text.length() < 2 || text.length() > 24_000 || text.equals(normalizedPrompt) ||
                    isControlLabel(text) || isTransientStatus(text)) continue;
            String key = fingerprint(text);
            if (currentCounts.getOrDefault(key, 0) > baselineCounts.getOrDefault(key, 0)) return value.trim();
        }
        return "";
    }

    private static String normalize(String value) { return value == null ? "" : value.replaceAll("\\s+", " ").trim(); }

    static String fingerprint(String value) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte item : digest) hex.append(String.format(Locale.ROOT, "%02x", item));
            return hex.toString();
        } catch (Exception ignored) { return Integer.toHexString(value.hashCode()); }
    }

    private static boolean isControlLabel(String value) {
        String lower = value.toLowerCase(Locale.ROOT);
        return lower.equals("send message") || lower.equals("new side chat") || lower.equals("ask anything") ||
            lower.equals("search") || lower.equals("share") || lower.equals("copy") || lower.equals("edit") ||
            lower.equals("regenerate") || lower.equals("stop") || lower.equals("stop generating") ||
            lower.equals("stop response") || lower.equals("message") || lower.startsWith("message the selected agents");
    }

    private static boolean isTransientStatus(String value) {
        String lower = value.toLowerCase(Locale.ROOT).replaceAll("[.…]+$", "").trim();
        return lower.equals("working") || lower.equals("thinking") || lower.equals("searching") ||
            lower.equals("generating") || lower.equals("responding") || lower.equals("typing") ||
            lower.equals("is working") || lower.equals("is thinking") || lower.equals("is searching") ||
            lower.equals("is generating") || lower.equals("is responding") || lower.equals("is typing") ||
            lower.equals("preparing a response") || lower.endsWith(" is working") ||
            lower.endsWith(" is thinking") || lower.endsWith(" is searching") ||
            lower.endsWith(" is generating") || lower.endsWith(" is responding") ||
            lower.endsWith(" is typing");
    }
}
