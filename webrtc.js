// WebRTC voice & video calling manager using the same Firestore `calls` signaling schema as Android

export class WebCallManager {
  constructor(signaling, onStateChange) {
    this.signaling = signaling;
    this.onStateChange = onStateChange;
    this.pc = null;
    this.localStream = null;
    this.remoteStream = null;
    this.unsubSession = null;
    this.unsubIce = null;
    this.seenCandidates = new Set();
    this.pendingIce = [];
    this.remoteDescSet = false;
    this.answerApplied = false;
    this.pendingOfferSdp = "";

    this.state = {
      phase: "IDLE", // IDLE | OUTGOING_RINGING | INCOMING_RINGING | CONNECTING | CONNECTED
      callId: "",
      callType: "AUDIO",
      peerUserId: "",
      peerName: "",
      isMuted: false,
      isVideoEnabled: true,
      note: "",
    };
  }

  emit(patch = {}) {
    this.state = { ...this.state, ...patch };
    this.onStateChange(this.state);
  }

  async startOutgoingCall(myUserId, myName, peerUserId, peerName, callType) {
    if (this.state.phase !== "IDLE") return;
    const callId = "call_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    this.seenCandidates.clear();
    this.answerApplied = false;
    this.emit({
      phase: "OUTGOING_RINGING",
      callId,
      callType,
      peerUserId,
      peerName,
      isMuted: false,
      isVideoEnabled: callType === "VIDEO",
      note: "Calling...",
    });

    try {
      await this.setupMediaAndPeer(callId, true, callType);
      const offer = await this.pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: callType === "VIDEO",
      });
      await this.pc.setLocalDescription(offer);
      await this.signaling.createCallOffer({
        callId,
        fromUserId: myUserId,
        fromName: myName,
        toUserId: peerUserId,
        callType,
        offerSdp: offer.sdp,
      });
      this.attachSessionListeners(callId, true);
    } catch (err) {
      this.endCall(false, err?.message || "Could not start call (mic/camera permission needed)");
    }
  }

  onIncomingCall(doc) {
    if (this.state.phase !== "IDLE" || !doc.offerSdp) return;
    this.pendingOfferSdp = doc.offerSdp;
    this.seenCandidates.clear();
    this.emit({
      phase: "INCOMING_RINGING",
      callId: doc.callId,
      callType: doc.callType === "VIDEO" ? "VIDEO" : "AUDIO",
      peerUserId: doc.fromUserId,
      peerName: doc.fromName || "Caller",
      isMuted: false,
      isVideoEnabled: doc.callType === "VIDEO",
      note: doc.callType === "VIDEO" ? "Incoming video call" : "Incoming voice call",
    });
    this.attachSessionListeners(doc.callId, false);
  }

  async acceptIncomingCall() {
    if (this.state.phase !== "INCOMING_RINGING" || !this.pendingOfferSdp) return;
    const { callId, callType } = this.state;
    this.emit({ phase: "CONNECTING", note: "Connecting..." });
    try {
      await this.setupMediaAndPeer(callId, false, callType);
      await this.pc.setRemoteDescription({ type: "offer", sdp: this.pendingOfferSdp });
      this.remoteDescSet = true;
      await this.flushIce();
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      await this.signaling.answerCall(callId, answer.sdp);
    } catch (err) {
      this.endCall(true, err?.message || "Could not accept call");
    }
  }

  async rejectIncomingCall() {
    if (this.state.callId) {
      await this.signaling.updateCallStatus(this.state.callId, "REJECTED").catch(() => {});
    }
    this.endCall(false, "");
  }

  async endCall(updateRemote = true, note = "") {
    const callId = this.state.callId;
    if (updateRemote && callId) {
      await this.signaling.updateCallStatus(callId, "ENDED").catch(() => {});
    }
    this.cleanup();
    this.emit({
      phase: "IDLE",
      callId: "",
      peerUserId: "",
      peerName: "",
      note,
    });
  }

  toggleMute() {
    if (!this.localStream) return;
    const next = !this.state.isMuted;
    this.localStream.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
    this.emit({ isMuted: next });
  }

  toggleVideo() {
    if (!this.localStream || this.state.callType !== "VIDEO") return;
    const next = !this.state.isVideoEnabled;
    this.localStream.getVideoTracks().forEach((t) => {
      t.enabled = next;
    });
    this.emit({ isVideoEnabled: next });
  }

  async setupMediaAndPeer(callId, isCaller, callType) {
    this.remoteDescSet = false;
    this.pendingIce = [];
    this.localStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: callType === "VIDEO" ? { facingMode: "user" } : false,
    });
    this.remoteStream = new MediaStream();

    this.pc = new RTCPeerConnection({
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
      ],
    });

    this.localStream.getTracks().forEach((track) => {
      this.pc.addTrack(track, this.localStream);
    });

    this.pc.ontrack = (event) => {
      event.streams[0]?.getTracks().forEach((track) => {
        this.remoteStream.addTrack(track);
      });
      this.onStateChange(this.state);
    };

    this.pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.signaling.sendIceCandidate(callId, isCaller, {
        sdpMid: event.candidate.sdpMid || "",
        sdpMLineIndex: event.candidate.sdpMLineIndex ?? 0,
        candidate: event.candidate.candidate || "",
      });
    };

    this.pc.oniceconnectionstatechange = () => {
      const s = this.pc?.iceConnectionState;
      if (s === "connected" || s === "completed") {
        this.emit({ phase: "CONNECTED", note: "Connected" });
      } else if ((s === "failed" || s === "disconnected" || s === "closed") && this.state.phase !== "IDLE") {
        this.endCall(true, "Call ended");
      }
    };
  }

  attachSessionListeners(callId, isCaller) {
    this.unsubSession?.();
    this.unsubSession = this.signaling.observeCallSession(callId, async (doc) => {
      if (doc.status === "ACCEPTED" && isCaller && !this.answerApplied && doc.answerSdp) {
        this.answerApplied = true;
        this.emit({ phase: "CONNECTING", note: "Connecting..." });
        await this.pc.setRemoteDescription({ type: "answer", sdp: doc.answerSdp });
        this.remoteDescSet = true;
        await this.flushIce();
      } else if (doc.status === "REJECTED" && this.state.callId === callId) {
        this.endCall(false, "Call declined");
      } else if (doc.status === "ENDED" && this.state.callId === callId) {
        this.endCall(false, "Call ended");
      }
    });

    this.unsubIce?.();
    this.unsubIce = this.signaling.observeIceCandidates(callId, !isCaller, async (cand) => {
      if (this.seenCandidates.has(cand.id)) return;
      this.seenCandidates.add(cand.id);
      const ice = new RTCIceCandidate({
        sdpMid: cand.sdpMid,
        sdpMLineIndex: cand.sdpMLineIndex,
        candidate: cand.candidate,
      });
      if (this.remoteDescSet && this.pc) {
        await this.pc.addIceCandidate(ice).catch(() => {});
      } else {
        this.pendingIce.push(ice);
      }
    });
  }

  async flushIce() {
    if (!this.pc) return;
    for (const ice of this.pendingIce) {
      await this.pc.addIceCandidate(ice).catch(() => {});
    }
    this.pendingIce = [];
  }

  cleanup() {
    this.unsubSession?.();
    this.unsubSession = null;
    this.unsubIce?.();
    this.unsubIce = null;
    this.pendingOfferSdp = "";
    this.remoteDescSet = false;
    this.answerApplied = false;
    this.pendingIce = [];
    this.localStream?.getTracks().forEach((t) => t.stop());
    this.localStream = null;
    this.remoteStream = null;
    this.pc?.close();
    this.pc = null;
  }
}
