import type {Job,JobRequest} from '../adapters/http/jobs';
import {message,type Message} from '../domain/messages';
import {i18n} from '../i18n';
export function taskError(error:NonNullable<Job['error']>):Message {
 const keys:Record<string,string>={device_failed:'task.deviceFailed',capability_unavailable:'task.capabilityUnavailable',publish_failed:'task.publishFailed',engine_error:'task.engineFailed'};
 return message(keys[error.code??'']??'error.unexpected',{diagnostic:error.message??error.code??''});
}
export function taskSummary(job: Job): string {
 const stage = job.stage ?? '';
 const devices = job.request?.devices;
 const models = job.request?.model;
 let operation: string, model: string | undefined, device: string | undefined;
 if (job.kind === 'pitch') {
  operation = i18n.t('pitch.taskTarget', { target: i18n.t(job.request?.pitch_track_role === 'backing' ? 'media.backing' : 'media.vocals') });
  model = models?.pitch?.name;
  device = devices?.pitch?.label;
 } else if (stage === 'analyzing' && job.kind === 'vocal') {
  operation = i18n.t('vocal.acousticAnalysis');
 } else if (job.kind === 'vocal' || stage === 'separating') {
  const backing = stage === 'separating_backing';
  operation = i18n.t(backing ? 'vocal.extractBacking' : 'vocal.separate');
  model = backing ? [job.request?.backing_lead_model, job.request?.backing_vocal_model].map(id => id && models?.[id]?.name).filter(Boolean).join(' / ') : models?.vocal?.name;
  device = devices?.vocal?.label;
 } else {
  operation = i18n.t('settings.alignment');
  model = models?.alignment?.name;
  device = devices?.alignment?.label;
 }
 const status = job.status === 'queued' ? i18n.t('task.queued') : job.status === 'cancel_requested' ? i18n.t('task.cancelling') : '';
 return [operation, model, device, status].filter(Boolean).join(' · ');
}

export function capabilityReason(capability: import('../adapters/http/client').Capabilities['items'][number]):string {
 const keys:Record<string,string>={model_path_missing:'capability.modelPath',model_invalid:'capability.modelInvalid',dependencies_missing:'capability.dependencies',publisher_missing:'capability.publisher'};
 return i18n.t(keys[capability.reason_code??'']??'task.capabilityUnavailable',{diagnostic:capability.reason??''});
}
