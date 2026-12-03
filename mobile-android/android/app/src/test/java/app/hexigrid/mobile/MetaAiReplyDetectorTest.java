package app.hexigrid.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import org.junit.Test;

public class MetaAiReplyDetectorTest {
    @Test public void findsNewReplyEvenWhenAccessibilityTreeListsItBeforeThePrompt() throws Exception {
        String oldReply = "Older answer";
        String reply = "I can help with that.";
        Map<String, Integer> baseline = counts(oldReply);

        assertEquals(reply, MetaAiReplyDetector.firstNewReply(
            Arrays.asList(reply, "Send", "Your current prompt", oldReply), "Your current prompt", baseline, false));
    }

    @Test public void neverTreatsPromptControlsOrGenerationStatusAsTheReply() throws Exception {
        Map<String, Integer> baseline = counts("Older answer");

        assertEquals("", MetaAiReplyDetector.firstNewReply(
            Arrays.asList("Your current prompt", "Send message", "Thinking…"), "Your current prompt", baseline, false));
        assertTrue(MetaAiReplyDetector.firstNewReply(
            Arrays.asList("A completed answer"), "Your current prompt", baseline, true).isEmpty());
    }

    @Test public void acceptsAnIdenticalReplyOnlyWhenItsVisibleOccurrenceIsNew() throws Exception {
        String repeated = "Same answer";
        assertEquals("", MetaAiReplyDetector.firstNewReply(Arrays.asList(repeated), "prompt", counts(repeated), false));
        assertEquals(repeated, MetaAiReplyDetector.firstNewReply(
            Arrays.asList(repeated, repeated), "prompt", counts(repeated), false));
    }

    private static Map<String, Integer> counts(String... values) throws Exception {
        Map<String, Integer> counts = new HashMap<>();
        for (String value : values) counts.merge(hash(value), 1, Integer::sum);
        return counts;
    }

    private static String hash(String value) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        StringBuilder hex = new StringBuilder(digest.length * 2);
        for (byte item : digest) hex.append(String.format(Locale.ROOT, "%02x", item));
        return hex.toString();
    }
}
