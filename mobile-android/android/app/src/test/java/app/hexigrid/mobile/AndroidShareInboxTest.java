package app.hexigrid.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import org.junit.Before;
import org.junit.Test;

public class AndroidShareInboxTest {
    @Before public void clearPendingShares() {
        AndroidShareInbox.PendingShare share;
        while ((share = AndroidShareInbox.first()) != null) AndroidShareInbox.consume(share.id);
    }

    @Test public void acceptsOnlyTextSendIntentsAndRetainsUntilMatchingConsume() {
        assertNull(AndroidShareInbox.accept("android.intent.action.VIEW", "text/plain", "ignore"));
        assertNull(AndroidShareInbox.accept("android.intent.action.SEND", "text/html", "ignore"));
        assertNull(AndroidShareInbox.accept("android.intent.action.SEND", "text/plain", ""));
        String id = AndroidShareInbox.accept("android.intent.action.SEND", "text/plain", "hello");
        AndroidShareInbox.PendingShare share = AndroidShareInbox.first();

        assertNotNull(id);
        assertEquals(id, share.id);
        assertEquals("hello", share.text);
        assertFalse(AndroidShareInbox.consume("stale-id").consumed);
        assertEquals("hello", AndroidShareInbox.first().text);
        assertTrue(AndroidShareInbox.consume(id).consumed);
        assertNull(AndroidShareInbox.first());
    }

    @Test public void truncatesAtCharacterBoundWithoutSplittingSurrogatePairs() {
        String input = repeat('x', AndroidShareInbox.MAX_TEXT_CHARS - 1) + "\uD83D\uDE00tail";
        String id = AndroidShareInbox.accept("android.intent.action.SEND", "text/plain", input);
        AndroidShareInbox.PendingShare share = AndroidShareInbox.first();

        assertNotNull(id);
        assertEquals(AndroidShareInbox.MAX_TEXT_CHARS - 1, share.text.length());
        assertTrue(share.text.chars().allMatch(ch -> ch == 'x'));
    }

    @Test public void boundsQueueAndPromotesNextOnlyAfterExactConsume() {
        String[] ids = new String[8];
        for (int i = 0; i < ids.length; i++) ids[i] = AndroidShareInbox.accept("android.intent.action.SEND", "text/plain", "item-" + i);
        assertNull(AndroidShareInbox.accept("android.intent.action.SEND", "text/plain", "overflow"));
        assertEquals("item-0", AndroidShareInbox.first().text);

        AndroidShareInbox.ConsumeResult result = AndroidShareInbox.consume(ids[0]);
        assertTrue(result.consumed);
        assertEquals("item-1", result.next.text);
        assertEquals("item-1", AndroidShareInbox.first().text);
    }

    private static String repeat(char value, int count) {
        StringBuilder result = new StringBuilder(count);
        for (int i = 0; i < count; i++) result.append(value);
        return result.toString();
    }
}
