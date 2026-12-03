package app.hexigrid.mobile;

import java.io.IOException;
import java.io.OutputStream;

final class BackupWriter {
    private BackupWriter() {}
    static void write(OutputStream output, byte[] bytes) throws IOException {
        if (output == null) throw new IOException("Destination is unavailable.");
        try (OutputStream out = output) {
            out.write(bytes);
            out.flush();
        }
    }
}
