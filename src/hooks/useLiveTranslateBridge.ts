import { useCallback, useEffect, useRef, useState } from 'react';
import { createWsUrlWithTicket } from '../lib/apiAuth';
import { LanguageCode } from '../shared/solarData';

export type TranslateBridgeStatus = 'idle' | 'connecting' | 'live' | 'error';

export interface TranslatedCaption {
  id: string;
  timestamp: string;
  direction: 'caller_to_dispatcher' | 'dispatcher_to_caller';
  sourceLang: string;
  targetLang: string;
  original: string;
  translated: string;
  via: 'live_audio' | 'text_demo';
}

function pcmFloatTo16BitBase64(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}

export function useLiveTranslateBridge() {
  const [status, setStatus] = useState<TranslateBridgeStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [targetLang, setTargetLang] = useState<Exclude<LanguageCode, 'auto'>>('en');
  const [direction, setDirection] = useState<'caller_to_dispatcher' | 'dispatcher_to_caller'>(
    'caller_to_dispatcher'
  );
  const [audioLevel, setAudioLevel] = useState(0);
  const [liveInput, setLiveInput] = useState('');
  const [liveOutput, setLiveOutput] = useState('');

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  const stopAllPlayback = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // Ignore
      }
    }
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
  }, []);

  const playAudioChunk = useCallback((base64Pcm: string) => {
    const ctx = outputCtxRef.current;
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const float32 = base64Pcm16ToFloat32(base64Pcm);
    if (float32.length === 0) return;

    let peak = 0;
    for (let i = 0; i < float32.length; i += 8) {
      const v = Math.abs(float32[i]);
      if (v > peak) peak = v;
    }
    setAudioLevel(Math.min(1, peak * 1.9));

    const buffer = ctx.createBuffer(1, float32.length, 24000);
    buffer.getChannelData(0).set(float32);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.02, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + buffer.duration;

    activeSourcesRef.current.add(source);
    source.onended = () => {
      activeSourcesRef.current.delete(source);
      if (activeSourcesRef.current.size === 0) setAudioLevel(0);
    };
  }, []);

  const cleanup = useCallback(() => {
    stopAllPlayback();
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) track.stop();
      mediaStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      void inputCtxRef.current.close();
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      void outputCtxRef.current.close();
      outputCtxRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setAudioLevel(0);
  }, [stopAllPlayback]);

  const stopBridge = useCallback(() => {
    cleanup();
    setStatus('idle');
  }, [cleanup]);

  const startBridge = useCallback(
    async (
      chosenTargetLang: Exclude<LanguageCode, 'auto'>,
      onTranscriptPair?: (input: string, output: string) => void
    ) => {
      cleanup();
      setErrorMessage(null);
      setLiveInput('');
      setLiveOutput('');
      setStatus('connecting');
      setTargetLang(chosenTargetLang);

      let inputAccum = '';
      let outputAccum = '';

      try {
        const inputCtx = new AudioContext({ sampleRate: 16000 });
        const outputCtx = new AudioContext({ sampleRate: 24000 });
        inputCtxRef.current = inputCtx;
        outputCtxRef.current = outputCtx;
        nextStartTimeRef.current = outputCtx.currentTime;

        const micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        mediaStreamRef.current = micStream;

        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = await createWsUrlWithTicket(
          `${wsProto}//${window.location.host}/live-translate?targetLang=${encodeURIComponent(chosenTargetLang)}&voice=Kore`
        );
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data) as {
            ready?: boolean;
            audio?: string;
            inputTranscript?: string;
            outputTranscript?: string;
            interrupted?: boolean;
            error?: string;
            sessionClosed?: boolean;
          };

          if (msg.ready) {
            setStatus('live');
            const source = inputCtx.createMediaStreamSource(micStream);
            const processor = inputCtx.createScriptProcessor(4096, 1, 1);
            processorRef.current = processor;
            source.connect(processor);
            processor.connect(inputCtx.destination);
            processor.onaudioprocess = (audioEvent) => {
              if (ws.readyState !== WebSocket.OPEN) return;
              const channel = audioEvent.inputBuffer.getChannelData(0);
              let rms = 0;
              for (let i = 0; i < channel.length; i += 16) rms += channel[i] * channel[i];
              if (activeSourcesRef.current.size === 0) {
                setAudioLevel(Math.min(1, Math.sqrt(rms / (channel.length / 16)) * 5));
              }
              ws.send(JSON.stringify({ audio: pcmFloatTo16BitBase64(channel) }));
            };
          }
          if (msg.audio) playAudioChunk(msg.audio);
          if (msg.interrupted) stopAllPlayback();
          if (msg.inputTranscript) {
            inputAccum += msg.inputTranscript;
            setLiveInput(inputAccum);
          }
          if (msg.outputTranscript) {
            outputAccum += msg.outputTranscript;
            setLiveOutput(outputAccum);
            onTranscriptPair?.(inputAccum, outputAccum);
          }
          if (msg.error) {
            setErrorMessage(msg.error);
            setStatus('error');
            cleanup();
          }
          if (msg.sessionClosed) {
            setStatus('idle');
            cleanup();
          }
        };

        ws.onerror = () => {
          setErrorMessage('Could not connect to Gemini Live Translate bridge.');
          setStatus('error');
          cleanup();
        };
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Microphone access required for live speech-to-speech translation.'
        );
        setStatus('error');
        cleanup();
      }
    },
    [cleanup, playAudioChunk, stopAllPlayback]
  );

  useEffect(() => {
    return () => cleanup();
  }, [cleanup]);

  return {
    status,
    errorMessage,
    targetLang,
    setTargetLang,
    direction,
    setDirection,
    audioLevel,
    liveInput,
    liveOutput,
    startBridge,
    stopBridge,
  };
}
