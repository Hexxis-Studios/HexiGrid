const revision = '0642207fc25f1a390cde0d7a4536de477d372b4a';
export const modelId = 'open-world-group/Supertonic-3-ONNX';
export const modelRoot = `https://huggingface.co/${modelId}/resolve/${revision}/`;
export const cacheName = `hexigrid-expressive-voice-${revision}`;
export const installedMarker = '/expressive-voice/install-complete';
export const voicePrefix = 'supertonic-3:';
export const voices = Array.from({ length: 10 }, (_, index) => {
  const female = index < 5;
  const number = index % 5 + 1;
  const id = `${female ? 'F' : 'M'}${number}`;
  return { id, name: voicePrefix + id, label: `${female ? 'Female' : 'Male'} ${number}` };
});

export const modelFiles = new Map([
  ['config.json', 248],
  ['tokenizer.json', 184532],
  ['tokenizer_config.json', 120],
  ['onnx/latent_denoiser_quantized.onnx', 65477984],
  ['onnx/text_encoder.onnx', 40268818],
  ['onnx/voice_decoder.onnx', 101435767],
  ...voices.map(({ id }) => [`voices/${id}.bin`, 51712]),
]);
export const downloadBytes = [...modelFiles.values()].reduce((sum, bytes) => sum + bytes, 0);
export const modelRevision = revision;
