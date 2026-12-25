package org.webrtc.audio;

import java.nio.ByteBuffer;

/** Sees each 10 ms of microphone sound just before WebRTC encodes it, and may change it in place.
 *  Lives in WebRTC's package because the hand-over it wraps is package-private. */
public final class PingUpMicHook implements WebRtcAudioRecord.Natives {
  public interface Mixer { void onMic(ByteBuffer buffer, int bytes); }

  private final WebRtcAudioRecordJni real = new WebRtcAudioRecordJni();
  private final Mixer mixer;
  private volatile ByteBuffer buffer;

  private PingUpMicHook(Mixer mixer) { this.mixer = mixer; }

  /** Before the first call. False: this WebRTC build has no such hand-over (sharing then has no sound). */
  public static boolean install(Mixer mixer) {
    try {
      WebRtcAudioRecordJni.setInstanceForTesting(new PingUpMicHook(mixer));
      return true;
    } catch (Throwable t) {
      return false;
    }
  }

  @Override
  public void cacheDirectBufferAddress(long handle, WebRtcAudioRecord caller, ByteBuffer byteBuffer) {
    buffer = byteBuffer;
    real.cacheDirectBufferAddress(handle, caller, byteBuffer);
  }

  @Override
  public void dataIsRecorded(long handle, WebRtcAudioRecord caller, int bytes, long captureTimestampNs) {
    ByteBuffer b = buffer;
    if (b != null) mixer.onMic(b, bytes);
    real.dataIsRecorded(handle, caller, bytes, captureTimestampNs);
  }
}
