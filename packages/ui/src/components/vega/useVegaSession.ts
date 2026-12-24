import React from 'react';
import { create } from 'zustand';

import { useDictationAudioSource, type DictationLevelListener } from '@/lib/dictation/use-dictation-audio-source';
import {
  VegaClient,
  type VegaConnection,
  type VegaGrantMethod,
  type VegaActivity,
  type VegaJob,
  type VegaMedia,
  type VegaPendingItem,
  type VegaServerMessage,
  type VegaTranscriptSource,
  type VegaVoiceEngine,
  type VegaVoiceStages,
  type VegaVoiceState,
} from '@/lib/vega/vega-client';

import { MIC_SEGMENT_SAMPLES, PreRollBuffer, SpeechDetector, VegaPlayer, pcmLevel } from './vega-audio';

export type VegaTranscriptEntry = {
  id: string;
  role: 'user' | 'vega' | 'narrator';
  text: string;
  final: boolean;
  /** The user said it; typed messages come back from the broker without the mark. */
  spoken: boolean;
  /** Who wrote a Vega line: Gemini itself, the manager, the narrator or the broker; absent from older servers. */
  source?: VegaTranscriptSource;
  /** `ungrounded`: answered a system question without a tool; `drift`: read a given line differently. */
  flags: string[];
  /** A page Vega drew; `text` is then its title. */
  page?: { html: string };
  /** When the server first sent the line, on its clock; absent from older servers. */
  at?: number;
  /** Arrived live on this client, so it is revealed as Vega says it; saved history shows at once. */
  streamed: boolean;
};

/** An activity row with the moment this client got it; the row fades on this client's clock. */
export type VegaActivityRow = VegaActivity & { receivedAt: number };

export type VegaShowRequest = { jobId: string; sessionId: string; hostId: string; seq: number };

export type VegaSessionState = {
  connection: VegaConnection;
  voiceState: VegaVoiceState;
  /** Vega naps, on every device alike: no sound of the user leaves this one. */
  napping: boolean;
  voiceAvailable: boolean;
  voiceEngine: VegaVoiceEngine;
  /** Which services hear and speak; null with an older server. */
  voiceStages: VegaVoiceStages | null;
  reason: string | null;
  transcript: VegaTranscriptEntry[];
  jobs: VegaJob[];
  pending: VegaPendingItem | null;
  error: string | null;
  /** The last answer to a card that the server could not carry out; a new object for each failure. */
  failedReply: { itemId: string } | null;
  show: VegaShowRequest | null;
  /** Texts the user typed and the broker has not echoed yet. */
  typed: string[];
  /** Only the client holding the voice gets it; a conversation grant must name it. */
  conversationId: string | null;
  grantAvailable: boolean;
  autoApprove: boolean;
  /** When the conversation grant runs out, on this client's clock. */
  autoApproveUntil: number | null;
  activity: VegaActivityRow[];
  /** The picture or clip open in the media window. */
  media: VegaMedia | null;
};

type VegaSessionEvent =
  | { type: 'connection'; connection: VegaConnection }
  | { type: 'server'; message: VegaServerMessage }
  | { type: 'typed'; text: string }
  | { type: 'media.closed' };

const TRANSCRIPT_LIMIT = 200;
const TYPED_LIMIT = 10;
const ACTIVITY_LIMIT = 4;

export const INITIAL_VEGA_SESSION: VegaSessionState = {
  connection: 'closed',
  voiceState: 'asleep',
  napping: false,
  voiceAvailable: true,
  voiceEngine: 'gemini',
  voiceStages: null,
  reason: null,
  transcript: [],
  jobs: [],
  pending: null,
  error: null,
  failedReply: null,
  show: null,
  typed: [],
  conversationId: null,
  grantAvailable: false,
  autoApprove: false,
  autoApproveUntil: null,
  activity: [],
  media: null,
};

const applyTranscript = (
  state: VegaSessionState,
  message: Extract<VegaServerMessage, { type: 'transcript' }>,
): VegaSessionState => {
  // The server withdraws words it showed live but will not answer by finishing the line empty.
  if (message.role === 'user' && message.final && !message.text) {
    return { ...state, transcript: state.transcript.filter((entry) => entry.id !== message.id) };
  }
  const index = state.transcript.findIndex((entry) => entry.id === message.id);
  if (index >= 0) {
    const transcript = [...state.transcript];
    transcript[index] = { ...transcript[index], text: message.text, final: message.final, source: message.source, flags: message.flags ?? [] };
    return { ...state, transcript };
  }
  const typedIndex = message.role === 'user' ? state.typed.indexOf(message.text.trim()) : -1;
  const entry: VegaTranscriptEntry = {
    id: message.id,
    role: message.role,
    text: message.text,
    final: message.final,
    spoken: message.role === 'user' && typedIndex < 0,
    source: message.source,
    flags: message.flags ?? [],
    page: message.page,
    at: message.at,
    streamed: true,
  };
  return {
    ...state,
    transcript: [...state.transcript, entry].slice(-TRANSCRIPT_LIMIT),
    typed: typedIndex < 0 ? state.typed : state.typed.filter((_, position) => position !== typedIndex),
  };
};

/** The server's saved lines replace every finished line here; a line still being spoken stays after them. */
const applyHistory = (
  state: VegaSessionState,
  message: Extract<VegaServerMessage, { type: 'history' }>,
): VegaSessionState => {
  const ids = new Set(message.lines.map((line) => line.id));
  const history: VegaTranscriptEntry[] = message.lines.map((line) => ({
    id: line.id,
    role: line.role,
    text: line.text,
    final: true,
    spoken: line.spoken ?? false,
    source: line.source,
    flags: line.flags ?? [],
    page: line.page,
    at: line.at,
    streamed: false,
  }));
  const live = state.transcript.filter((entry) => !entry.final && !ids.has(entry.id));
  return { ...state, transcript: [...history, ...live].slice(-TRANSCRIPT_LIMIT) };
};

const applyServerMessage = (state: VegaSessionState, message: VegaServerMessage): VegaSessionState => {
  switch (message.type) {
    case 'state':
      return {
        ...state,
        voiceState: message.state,
        napping: Boolean(message.nap),
        voiceAvailable: message.voiceAvailable,
        voiceEngine: message.voiceEngine ?? state.voiceEngine,
        voiceStages: message.voiceStages ?? null,
        reason: message.reason ?? null,
        conversationId: message.conversationId ?? null,
        grantAvailable: message.grantAvailable ?? false,
        autoApprove: message.autoApprove ?? false,
        autoApproveUntil: message.autoApprove && message.autoApproveExpiresInMs !== undefined ? Date.now() + message.autoApproveExpiresInMs : null,
      };
    case 'transcript':
      return applyTranscript(state, message);
    case 'history':
      return applyHistory(state, message);
    case 'jobs':
      return { ...state, jobs: message.jobs };
    case 'job.step':
      return { ...state, jobs: state.jobs.map((job) => (job.id === message.jobId ? { ...job, step: message.step ?? undefined } : job)) };
    case 'pending':
      return { ...state, pending: message.item };
    case 'show':
      return { ...state, show: { jobId: message.jobId, sessionId: message.sessionId, hostId: message.hostId, seq: (state.show?.seq ?? 0) + 1 } };
    case 'error':
      return { ...state, error: message.message, failedReply: message.itemId ? { itemId: message.itemId } : state.failedReply };
    case 'audio.flush':
      return state;
    case 'activity':
      return { ...state, activity: [...state.activity, { ...message, receivedAt: Date.now() }].slice(-ACTIVITY_LIMIT) };
    case 'media':
      return { ...state, media: message };
  }
};

export const vegaSessionReducer = (state: VegaSessionState, event: VegaSessionEvent): VegaSessionState => {
  switch (event.type) {
    case 'connection':
      return event.connection === 'open'
        ? { ...state, connection: 'open', error: null }
        : {
            ...state,
            connection: event.connection,
            voiceState: 'asleep',
            // Its end would go unheard; what was answered comes back with the saved history.
            transcript: state.transcript.filter((entry) => entry.role !== 'user' || entry.final),
          };
    case 'server':
      return applyServerMessage(state, event.message);
    case 'typed':
      return { ...state, typed: [...state.typed, event.text.trim()].slice(-TYPED_LIMIT) };
    case 'media.closed':
      return { ...state, media: null };
  }
};

type VegaSessionStore = VegaSessionState & { dispatch: (event: VegaSessionEvent) => void; reset: () => void };

/** The live conversation, readable outside the view (the sidebar entry shows its state). */
export const useVegaSessionStore = create<VegaSessionStore>()((set) => ({
  ...INITIAL_VEGA_SESSION,
  dispatch: (event) => set((state) => vegaSessionReducer(state, event)),
  reset: () => set(INITIAL_VEGA_SESSION),
}));

const isListening = (state: VegaVoiceState): boolean => state === 'listening' || state === 'thinking' || state === 'speaking';

export type VegaMicStatus = 'off' | 'starting' | 'on' | 'denied';

/**
 * Connects to the broker while the Vega view is mounted and wires the
 * microphone and the speaker to it. Microphone audio goes out only while
 * Vega listens; asleep, local speech detection sends the wake and the
 * pre-roll follows once it listens again.
 */
export const useVegaSession = () => {
  const dispatch = useVegaSessionStore((state) => state.dispatch);
  const [micStatus, setMicStatus] = React.useState<VegaMicStatus>('off');
  const [callActive, setCallActive] = React.useState(false);
  const [speakerMuted, setSpeakerMuted] = React.useState(false);

  const playerRef = React.useRef<VegaPlayer | null>(null);
  const clientRef = React.useRef<VegaClient | null>(null);
  const detectorRef = React.useRef(new SpeechDetector());
  const preRollRef = React.useRef(new PreRollBuffer());
  const wakingRef = React.useRef(false);
  const micOnRef = React.useRef(false);
  const callActiveRef = React.useRef(false);
  const callAwakeRef = React.useRef(false);
  const voiceLevelListenersRef = React.useRef(new Set<DictationLevelListener>());

  React.useEffect(() => {
    const player = new VegaPlayer();
    const client = new VegaClient({
      onConnection: (connection) => {
        dispatch({ type: 'connection', connection });
        // With the microphone muted no speech will wake the call again after a drop.
        if (connection === 'open' && callActiveRef.current && callAwakeRef.current && !micOnRef.current) {
          client.send({ type: 'wake', rejoin: true });
          client.send({ type: 'mic', on: false });
        }
      },
      onAudio: (frame) => {
        player.enqueue(frame);
        const level = pcmLevel(new Int16Array(frame, 0, Math.floor(frame.byteLength / 2)));
        for (const listener of voiceLevelListenersRef.current) listener(level);
      },
      onMessage: (message) => {
        if (message.type === 'audio.flush') player.flush();
        if (message.type === 'state') callAwakeRef.current = message.state !== 'asleep';
        dispatch({ type: 'server', message });
      },
      isConversationActive: () => callActiveRef.current || player.isPlaying(),
    });
    playerRef.current = player;
    clientRef.current = client;
    client.start();
    return () => {
      client.stop();
      player.close();
      clientRef.current = null;
      playerRef.current = null;
      useVegaSessionStore.getState().reset();
    };
  }, [dispatch]);

  const voiceState = useVegaSessionStore((state) => state.voiceState);
  const napping = useVegaSessionStore((state) => state.napping);
  React.useEffect(() => {
    if (!isListening(voiceState) && !napping) return;
    wakingRef.current = false;
    const preRoll = preRollRef.current.drain();
    if (!napping) for (const segment of preRoll) clientRef.current?.sendAudio(segment);
  }, [voiceState, napping]);

  const handleSegment = React.useCallback((pcm: Int16Array) => {
    const client = clientRef.current;
    // The recorder still delivers audio while it stops.
    if (!client || !micOnRef.current) return;
    const { voiceState: current, napping } = useVegaSessionStore.getState();
    if (napping) return;
    // The server's state flips back to listening before the queued voice has finished playing, so the
    // speaker itself decides: its echo must not reach Gemini as the user cutting in.
    const vegaAudible = current === 'speaking' || (playerRef.current?.isPlaying() ?? false);
    const speech = detectorRef.current.push(pcmLevel(pcm), vegaAudible);
    if (isListening(current)) {
      if (!vegaAudible || speech) client.sendAudio(pcm);
      return;
    }
    preRollRef.current.push(pcm, wakingRef.current);
    if (speech && !wakingRef.current && current === 'asleep') {
      wakingRef.current = true;
      client.send({ type: 'wake' });
    }
  }, []);

  const microphone = useDictationAudioSource({
    onPcmSegment: handleSegment,
    segmentSamples: MIC_SEGMENT_SAMPLES,
  });

  const startMic = React.useCallback(async () => {
    playerRef.current?.prepare();
    setMicStatus('starting');
    detectorRef.current.reset();
    micOnRef.current = true;
    try {
      await microphone.start();
    } catch {
      micOnRef.current = false;
      setMicStatus('denied');
      return;
    }
    callActiveRef.current = true;
    setMicStatus('on');
    setCallActive(true);
    clientRef.current?.send({ type: 'mic', on: true });
    if (useVegaSessionStore.getState().voiceState === 'asleep') {
      wakingRef.current = true;
      clientRef.current?.send({ type: 'wake' });
    }
  }, [microphone]);

  const stopMic = React.useCallback(async () => {
    micOnRef.current = false;
    preRollRef.current.drain();
    wakingRef.current = false;
    await microphone.stop();
    setMicStatus('off');
  }, [microphone]);

  /** Mutes or opens the microphone and nothing else: the call, Vega's voice and the jobs go on. */
  const pressMic = React.useCallback(async () => {
    if (micStatus === 'starting') return;
    if (micStatus !== 'on') {
      await startMic();
      return;
    }
    const stopped = stopMic();
    // Before the recorder has stopped: until then the server could still answer a sentence the mute cut off.
    clientRef.current?.send({ type: 'mic', on: false });
    await stopped;
  }, [micStatus, startMic, stopMic]);

  /** Cuts Vega off mid-sentence. */
  const interrupt = React.useCallback(() => {
    playerRef.current?.flush();
    clientRef.current?.send({ type: 'interrupt' });
  }, []);

  const sendText = React.useCallback((text: string): boolean => {
    const trimmed = text.trim();
    if (!trimmed || !clientRef.current) return false;
    if (!clientRef.current.send({ type: 'text', text: trimmed })) return false;
    dispatch({ type: 'typed', text: trimmed });
    return true;
  }, [dispatch]);

  const approve = React.useCallback((item: VegaPendingItem, decision: 'approve' | 'deny'): boolean => (
    clientRef.current?.send({ type: 'approve', jobId: item.jobId, itemId: item.id, decision }) ?? false
  ), []);

  /** Approves the item and every later one of its type, on every device, until the rule is removed in Settings. */
  const approveAlways = React.useCallback((item: VegaPendingItem, method: VegaGrantMethod): boolean => (
    clientRef.current?.send({ type: 'approve', jobId: item.jobId, itemId: item.id, decision: 'approve', scope: 'always', method }) ?? false
  ), []);

  const revokeAutoApprove = React.useCallback((): boolean => clientRef.current?.send({ type: 'revoke' }) ?? false, []);

  const answer = React.useCallback((item: VegaPendingItem, text: string): boolean => (
    clientRef.current?.send({ type: 'answer', jobId: item.jobId, itemId: item.id, answer: text }) ?? false
  ), []);

  const toggleSpeaker = React.useCallback(() => {
    playerRef.current?.setMuted(!speakerMuted);
    setSpeakerMuted(!speakerMuted);
  }, [speakerMuted]);

  const endCall = React.useCallback(async () => {
    callActiveRef.current = false;
    setCallActive(false);
    await stopMic();
    clientRef.current?.send({ type: 'sleep' });
  }, [stopMic]);

  const subscribeVoiceLevel = React.useCallback((listener: DictationLevelListener) => {
    voiceLevelListenersRef.current.add(listener);
    return () => {
      voiceLevelListenersRef.current.delete(listener);
    };
  }, []);

  const closeMedia = React.useCallback(() => dispatch({ type: 'media.closed' }), [dispatch]);

  return { closeMedia, micStatus, callActive, pressMic, interrupt, startMic, speakerMuted, toggleSpeaker, endCall, sendText, approve, approveAlways, revokeAutoApprove, answer, subscribeLevel: microphone.subscribeLevel, subscribeVoiceLevel };
};
