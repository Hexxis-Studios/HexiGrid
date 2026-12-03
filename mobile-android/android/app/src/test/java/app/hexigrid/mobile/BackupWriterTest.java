package app.hexigrid.mobile;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertThrows;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import org.junit.Test;

public class BackupWriterTest {
    @Test public void writesAndClosesBeforeReportingSuccess() throws Exception {
        ByteArrayOutputStream stream = new ByteArrayOutputStream();
        BackupWriter.write(stream, new byte[]{1, 2, 3});
        assertArrayEquals(new byte[]{1, 2, 3}, stream.toByteArray());
        assertThrows(IOException.class, () -> BackupWriter.write(new OutputStream() {
            @Override public void write(int value) {}
            @Override public void close() throws IOException { throw new IOException("close failed"); }
        }, new byte[]{1}));
    }

    @Test public void rejectsFailedOrMissingDestination() {
        assertThrows(IOException.class, () -> BackupWriter.write(null, new byte[]{1}));
        assertThrows(IOException.class, () -> BackupWriter.write(new OutputStream() {
            @Override public void write(int value) throws IOException { throw new IOException("disk full"); }
        }, new byte[]{1}));
    }
}
