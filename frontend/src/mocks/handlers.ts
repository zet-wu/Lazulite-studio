import { zipFiles } from '../adapters/karaoke-output';
import { http, HttpResponse } from 'msw';
import { capabilities, document, emptyDocument, jobs, projects, sampleProject, session } from './data';

const root = '/api/v1';
const scenario = () => new URL(location.href).searchParams.get('scenario') ?? 'normal';
const response = <T>(body: T) => scenario() === 'loading' ? new Promise<never>(() => undefined) : HttpResponse.json(body as Record<string, unknown>);
const error = (status: number, code: string, message: string, retryable = false) => HttpResponse.json({ code, message, request_id: `mock-${status}`, retryable }, { status });
let currentDocument: typeof document = JSON.parse(sessionStorage.getItem('studio-mock-document') ?? 'null') ?? document;
let searchConditions={title:'',artist:'',album:''};

const mockPreferences = {version:1,revision:0,library_id:'00000000000000000000000000000001',values:JSON.parse(sessionStorage.getItem('studio-mock-preferences')??'{}') as Record<string,string>};
export const handlers = [
  http.get(`${root}/reading/dictionaries`,()=>response({dictionaries:scenario()==='dictionary-candidates'?[{id:'dict',instance:'test',manifest:{name:'测试词典',version:'1',region:'粤语'},sources:{},error:null}]:[],errors:[]})),
  http.post(`${root}/reading/dictionaries/:ident/analyze`,async({request})=>{
    const body=await request.json() as {instance:string;lines:{id:string;text:string}[]};
    const result={instance:body.instance,version:'1',ranges:body.lines.map(line=>({line_id:line.id,base_start:0,base_end:Array.from(line.text).length,base:line.text,status:'ambiguous',units:['syut3'],alternatives:[['syut3'],['jyut6']]}))};
    return new URL(request.url).searchParams.get('stream')==='true'?new HttpResponse(JSON.stringify({result})+'\n',{headers:{'Content-Type':'application/x-ndjson'}}):response(result);
  }),
  http.get(`${root}/vocal-models`,()=>response({directory:'/portable/vocal-models',editable:true,source:'portable',error:null,devices:{vocal:{actual:'cpu',preferred:'cpu',label:'CPU',runtime_ok:true,reason:null}},selected_model_id:'demucs',items:[
    {id:'demucs',type:'demucs',name:'Demucs',status:'ready'},
    {id:'bs-karaoke',type:'bs-karaoke',name:'BS Karaoke',status:scenario()==='missing-vocal-model'?'invalid':'ready',reason:'Missing weights'},
  ]})),
  http.get(`${root}/model-downloads`,()=>response({can_install:false,reason:null,default_package_ids:[],recommended_pitch_package_id:'game-small',groups:[],tasks:[]})),
  http.get(`${root}/alignment-models`,()=>response({directory:'/portable/models',editable:true,source:'portable',error:null,default_fusion_model_ids:[],items:[]})),
  http.get(`${root}/pitch-models`, () => response({
    schema_version: 'studio-pitch-models-v1', directory: '/portable/pitch-models', editable: true,
    recommended_model_id: 'GAME-1.0-small', device: { actual: 'cpu', preferred: 'cpu', label: 'CPU', runtime_ok: true },
    items: Object.entries({ small: 46886125, medium: 184550485, large: 366297733 }).map(([size, download_bytes]) => ({
      id: `GAME-1.0-${size}`, name: `GAME-1.0-${size}`, type: 'game', size, download_bytes, status: 'missing',
      license: 'CC-BY-NC-SA-4.0', languages: [], release_url: 'https://github.com/openvpi/GAME/releases/tag/v1.0.0',
    })),
  })),
  // Synthetic demo analysis; linguistic behavior is exercised against the real service.
  http.post(`${root}/reading/particles`, () => response({ranges:[]})),

  http.get(`${root}/runtime`,()=>response({library_id:mockPreferences.library_id})),
  http.get(`${root}/settings`,()=>HttpResponse.json(mockPreferences,{headers:{ETag:`"${mockPreferences.revision}"`}})),
  http.patch(`${root}/settings`,async({request})=>{
    if(scenario()==='preference-failure')return error(500,'write_failed','Preference write failed');
    if(request.headers.get('if-match')!==`"${mockPreferences.revision}"`)return error(409,'settings_conflict','偏好发生冲突');
    const body=await request.json() as {changes:Record<string,string|null>};
    for(const [key,value] of Object.entries(body.changes)){if(value===null)delete mockPreferences.values[key];else mockPreferences.values[key]=value;}
    sessionStorage.setItem('studio-mock-preferences',JSON.stringify(mockPreferences.values));
    mockPreferences.revision++;return response(mockPreferences);
  }),
  http.post(`${root}/jobs/:jid/retry-cpu`,()=>error(409,'retry_unavailable','演示任务不执行模型重试')),

  http.get(`${root}/projects/:projectId/storage`,()=>response({total_bytes:11534336,categories:{source:8388608,vocals:1048576,cache:1048576,snapshots:1048576,other:0},measured_at:new Date().toISOString()})),
  http.get(`${root}/projects/:projectId/archive`, () => new HttpResponse(zipFiles([
    {name:'manifest.json',text:JSON.stringify({format:'lazulite-studio-project',version:1,name:sampleProject.name,project:'project.json'})},
    {name:'project.json',text:JSON.stringify({...currentDocument.document,acoustics:{...currentDocument.document.acoustics,analysisId:null,backingAnalysisId:null}})},
  ]),{headers:{'Content-Type':'application/zip'}})),
  http.post(`${root}/project-archives`, () => error(422,'mock_archive_import','演示服务不持久化工程导入，请使用实际服务',false)),
  http.get(`${root}/projects/:projectId/embedded-lyrics`, () => response({ asset_id: 'sample-asset', candidates: [
    { id: 'one', label: 'USLT · eng', format: 'elrc', content: '[00:01.000]<00:01.000>Hello<00:02.000> world<00:03.000>' },
    { id: 'two', label: 'USLT · jpn', format: 'lrc', content: '[00:02.000]別の歌詞' },
    { id: 'plain', label: 'USLT · und', error_code: 'invalid_format', error: '不支持的内嵌歌词结构', raw_text_preview: 'Plain lyric', raw_text_length: 11, raw_text: 'Plain lyric' },
  ] })),
  http.get(`${root}/projects/:projectId/vocals`, () => HttpResponse.json({items:[]})),
  http.get(`${root}/projects/:projectId/pitch`, () => error(404, 'pitch_not_available', '此人声音轨暂无已完成的音符分析')),
  http.post(`${root}/projects/:projectId/jobs/pitch`, () => error(422, 'pitch_model_unavailable', '演示服务未安装 GAME 模型')),
  http.get(`${root}/projects/:projectId/source-metadata`, () => response({asset_id:sampleProject.asset?.id,conditions:{title:"源音频标题",artist:"",album:""},metadata:{title:["源音频标题"],artist:[],album:[],composer:[],lyricist:[],arranger:[],mixer:[],producer:[]}})),
  http.get(`${root}/projects/:projectId/search-conditions`, () => response(searchConditions)),
  http.put(`${root}/projects/:projectId/search-conditions`, async ({request}) => { searchConditions=await request.json() as typeof searchConditions; return response(searchConditions); }),
  http.get(`${root}/session`, () => scenario() === 'expired' ? error(401, 'session_expired', '登录已过期') : response(session)),
  http.get(`${root}/capabilities`, () => scenario() === 'error' ? error(503, 'service_unavailable', '服务暂不可用', true) : response(capabilities)),
  http.get(`${root}/projects`, () => scenario() === 'error' ? error(503, 'service_unavailable', '服务暂不可用', true) : scenario() === 'empty' ? response({ schema_version: 'studio-project-list-v1', items: [], next_cursor: null }) : response(projects)),
  http.get(`${root}/projects/:projectId`, ({ params }) => scenario() === 'error' ? error(503, 'service_unavailable', '服务暂不可用', true) : params.projectId === 'sample-project' ? response(scenario() === 'no-music' ? { ...sampleProject, asset: null } : scenario() === 'long' ? { ...sampleProject, asset: { ...sampleProject.asset, duration_ms: 1_800_000, source_duration_ms: 1_800_000 } } : sampleProject) : error(404, 'project_not_found', '项目不存在')),
  http.get(`${root}/projects/:projectId/jobs`, ({ params }) => scenario() === 'error' ? error(503, 'service_unavailable', '服务暂不可用', true) : params.projectId === 'sample-project' ? response(jobs) : error(404, 'project_not_found', '项目不存在')),
  http.get(`${root}/projects/:projectId/packaging`, ({ params }) => params.projectId === 'sample-project' ? response({ filename: 'hoshi.m4a', format_label: 'M4A', asset_id: 'sample-asset', supported: true, container: 'mp4', tracks: [], error: null }) : error(404, 'project_not_found', '项目不存在')),
  http.post(`${root}/projects/:projectId/packaging/download`, ({ params }) => params.projectId !== 'sample-project' ? error(404, 'project_not_found', '项目不存在') : error(422, 'mock_packaging', '演示模式不生成媒体文件，请连接真实服务打包')),
  http.get(`${root}/projects/:projectId/document`, ({ params }) => scenario() === 'error' ? error(503, 'service_unavailable', '服务暂不可用', true) : params.projectId === 'sample-project' ? response(scenario() === 'empty' ? emptyDocument : scenario() === 'no-music' ? {...currentDocument, source_asset_id:null} : currentDocument) : error(404, 'project_not_found', '项目不存在')),
  http.get(`${root}/projects/:projectId/beat-grid/estimate`, ({ request }) => {
    const asset_id = new URL(request.url).searchParams.get('asset_id');
    if (scenario() === 'no-music') return error(404, 'audio_not_found', '上传音乐后可用');
    if (asset_id !== sampleProject.asset?.id) return error(409, 'source_conflict', '源音频已改变');
    return response({ schema_version: 'studio-beat-estimate-v1', asset_id,
      candidates: [{ bpm: 120, strength: 0.93, grid_offset_ms: 0, half_bpm: 60, double_bpm: 240 }],
      stability: { status: 'stable', windows: [] } });
  }),
  http.get(`${root}/projects/:projectId/beat-grid/fit`, ({ request }) => {
    const params = new URL(request.url).searchParams, revision = params.get('revision');
    if (revision !== currentDocument.revision) return error(412, 'revision_conflict', '项目已更新');
    return response({ schema_version: 'studio-beat-fit-v1', asset_id: currentDocument.source_asset_id, revision,
      bpm: Number(params.get('bpm')), onset_count: 3, phase: { grid_offset_ms: 0, strength: 0.87 } });
  }),
  http.put(`${root}/projects/:projectId/media-users/:pageId`, () => new HttpResponse(null, { status: 204 })),
  http.delete(`${root}/projects/:projectId/media-users/:pageId`, () => new HttpResponse(null, { status: 204 })),
  http.get(`${root}/projects/:projectId/waveform`, ({ params, request }) => {
    if (params.projectId !== 'sample-project') return error(404, 'project_not_found', '项目不存在');
    const query = new URL(request.url).searchParams;
    const bucket_ms = 10 * 2 ** Number(query.get('level') ?? 8);
    const start_ms = Math.floor(Number(query.get('start_ms') ?? 0) / bucket_ms) * bucket_ms;
    const end_ms = Math.ceil(Number(query.get('end_ms') ?? 120_000) / bucket_ms) * bucket_ms;
    const maximum = Array.from({ length: Math.max(0, (end_ms - start_ms) / bucket_ms) }, (_, index) => (Math.floor((start_ms + index * bucket_ms) / 500) !== Math.floor((start_ms + (index - 1) * bucket_ms) / 500) ? 0.8 : 0.1));
    return response({ schema_version: 'studio-waveform-v1', asset_id: 'sample-asset', asset_hash: 'sample', version: 'peaks-v1', level: Number(query.get('level') ?? 8), start_ms, end_ms, bucket_ms, minimum: maximum.map((value) => -value), maximum });
  }),
  http.get(`${root}/projects/:projectId/audio-excerpt`, ({ params, request }) => {
    if (params.projectId !== 'sample-project') return error(404, 'project_not_found', '项目不存在');
    const query = new URL(request.url).searchParams, start = Number(query.get('start_ms')), end = Number(query.get('end_ms'));
    if (query.has('source_asset_id') && query.get('source_asset_id') !== sampleProject.asset?.id) return error(409, 'source_conflict', '源音频已改变');
    if (query.has('vocal')) return error(404, 'vocal_not_found', '演示模式没有人声结果');
    if (!query.has('start_ms') || !query.has('end_ms') || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end-start > 30000 || end > (sampleProject.asset?.duration_ms ?? 0)) return error(422, 'audio_excerpt_invalid', '音频范围无效');
    const frames = (end-start)*16, buffer = new ArrayBuffer(44+frames*2), view = new DataView(buffer);
    const text = (offset: number, value: string) => Array.from(value).forEach((char,index) => view.setUint8(offset+index,char.charCodeAt(0)));
    text(0,'RIFF'); view.setUint32(4,36+frames*2,true); text(8,'WAVE'); text(12,'fmt '); view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true); view.setUint32(24,16000,true); view.setUint32(28,32000,true); view.setUint16(32,2,true); view.setUint16(34,16,true); text(36,'data'); view.setUint32(40,frames*2,true);
    for (let index=0; index<frames; index++) view.setInt16(44+index*2,Math.round(Math.sin(2*Math.PI*440*(start/1000+index/16000))*9000),true);
    return new HttpResponse(buffer, { headers: { 'Content-Type':'audio/wav', 'X-Sample-Rate':'16000', 'X-Source-Kind':'original', 'X-Actual-Start-Ms':String(start), 'X-Actual-End-Ms':String(end), 'X-Channel-View':query.get('channel_view') ?? 'mix' } });
  }),
  http.get(`${root}/projects/:projectId/spatial-acoustics`, ({ params, request }) => {
    if (params.projectId !== 'sample-project') return error(404, 'project_not_found', '项目不存在');
    const query = new URL(request.url).searchParams;
    return response({ schema_version:'studio-spatial-acoustics-v1', asset_id:'sample-asset', source:'original', stft_mid_bypassed:false,
      vocal_result_id:null, actual_range_ms:[Number(query.get('start_ms')),Number(query.get('end_ms'))], band_hz:[150,4000],
      center_ratio:1, side_ratio:0, left_right_balance:0, coherence:1 });
  }),
  http.get(`${root}/projects/:projectId/pcm`, ({ params, request }) => {
    if (params.projectId !== 'sample-project') return error(404, 'project_not_found', '项目不存在');
    const query = new URL(request.url).searchParams;
    const start = Number(query.get('start_ms') ?? 0), end = Number(query.get('end_ms') ?? 0);
    if (end <= start || end - start > 4_060) return error(422, 'invalid_range', 'PCM 范围无效');
    const rate = 48_000;
    const pcm = Int16Array.from({ length: Math.round(end / 1_000 * rate) - Math.round(start / 1_000 * rate) }, (_, index) => Math.round(Math.sin(2 * Math.PI * 440 * (index + Math.round(start / 1_000 * rate)) / rate) * 9000));
    return new HttpResponse(pcm.buffer, { headers: { 'content-type': 'application/octet-stream', 'x-sample-rate': String(rate), 'x-channels': '1' } });
  }),
  http.put(`${root}/projects/:projectId/document`, async ({ params, request }) => {
    if (params.projectId !== 'sample-project') return error(404, 'project_not_found', '项目不存在');
    const body = await request.json() as { revision?: string; document?: typeof currentDocument.document };
    currentDocument = { ...currentDocument, revision: 'sample-r2', document: body.document ?? currentDocument.document };
    sessionStorage.setItem('studio-mock-document', JSON.stringify(currentDocument));
    const next = { revision: currentDocument.revision };
    return HttpResponse.json(next, { headers: { ETag: '"sample-r2"' } });
  }),
];
