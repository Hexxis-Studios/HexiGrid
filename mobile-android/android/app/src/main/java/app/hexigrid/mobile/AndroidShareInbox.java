package app.hexigrid.mobile;

import java.util.ArrayDeque;
import java.util.Iterator;
import java.util.UUID;

final class AndroidShareInbox {
    static final int MAX_TEXT_CHARS = 64_000;
    private static final int MAX_PENDING = 8;
    private static final ArrayDeque<PendingShare> pending = new ArrayDeque<>();

    private AndroidShareInbox() {}

    static synchronized String accept(String action, String mimeType, CharSequence value) {
        if (!"android.intent.action.SEND".equals(action)
                || !"text/plain".equals(mimeType)
                || value == null
                || pending.size() >= MAX_PENDING) return null;

        int end = Math.min(value.length(), MAX_TEXT_CHARS);
        if (end == 0) return null;
        if (end < value.length() && Character.isHighSurrogate(value.charAt(end - 1)) && Character.isLowSurrogate(value.charAt(end))) end--;
        String text = value.subSequence(0, end).toString();

        String id = UUID.randomUUID().toString();
        pending.addLast(new PendingShare(id, text));
        return id;
    }

    static synchronized PendingShare first() {
        return pending.peekFirst();
    }

    static synchronized ConsumeResult consume(String id) {
        if (id == null || id.isEmpty()) return new ConsumeResult(false, null);
        for (Iterator<PendingShare> it = pending.iterator(); it.hasNext();) {
            if (id.equals(it.next().id)) {
                it.remove();
                return new ConsumeResult(true, pending.peekFirst());
            }
        }
        return new ConsumeResult(false, null);
    }

    static final class PendingShare {
        final String id;
        final String text;

        PendingShare(String id, String text) {
            this.id = id;
            this.text = text;
        }
    }

    static final class ConsumeResult {
        final boolean consumed;
        final PendingShare next;

        ConsumeResult(boolean consumed, PendingShare next) {
            this.consumed = consumed;
            this.next = next;
        }
    }
}
