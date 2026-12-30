import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPlugin} from './sdk.mjs';
import {createLinkdownService} from './service.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serviceDir = path.resolve(here, '..', '..', 'service');
const MY_FAVORITES_URL = 'https://www.bilibili.com/account/favlist';
let service = null;

function loadRuntimeManifest() {
  try {
    return JSON.parse(fs.readFileSync(new URL('./ffmpeg-runtime.json', import.meta.url), 'utf8'));
  } catch (error) {
    return {schema: 0, error: error.message || 'ffmpeg runtime 清单读取失败'};
  }
}

createPlugin({
  id: 'leijixu.linkdown',
  activate: async context => {
    service = createLinkdownService({
      context,
      paths: {
        linkCore: path.join(serviceDir, 'link-core.exe'),
        panEngine: path.join(serviceDir, 'pan-engine.exe'),
      },
      runtimeManifest: loadRuntimeManifest(),
    });
    await service.start();
  },
  deactivate: async () => {
    await service?.stop();
    service = null;
  },
  commands: {
    'linkdown.view': () => service.view(),
    'linkdown.runtimeStatus': () => service.runtimeStatus(),
    'linkdown.runtimeInstall': () => service.startRuntimeInstall(),
    'linkdown.detect': params => service.detect(String(params.text ?? '')),
    'linkdown.openShare': params => service.openShare(params.link, String(params.pwd ?? '')),
    'linkdown.listShareDir': params => service.listShareDir(String(params.sessionId ?? ''), String(params.dirId ?? '')),
    'linkdown.shareDownloadNote': params => service.shareDownloadNote(String(params.sessionId ?? '')),
    'linkdown.closeShare': params => service.closeShare(String(params.sessionId ?? '')),
    'linkdown.addShareTasks': params => service.addShareTasks(params.sessionId, params.entries, String(params.saveDir ?? '')),
    'linkdown.cloudAccounts': () => service.cloudAccounts(),
    'linkdown.cloudTempInfo': params => service.cloudTempInfo(String(params.provider ?? '')),
    'linkdown.cloudCleanTemp': params => service.cleanCloudTemp(String(params.provider ?? '')),
    'linkdown.cloudLoginStart': params => service.startCloudLogin(String(params.provider ?? '')),
    'linkdown.cloudLoginStatus': () => service.cloudLoginStatus(),
    'linkdown.cloudLoginCancel': () => service.cancelCloudLogin(),
    'linkdown.cloudLogout': params => service.logoutCloud(String(params.provider ?? '')),
    'linkdown.tasks': () => service.listTasks(),
    'linkdown.panPause': params => service.pausePanTask(params.id),
    'linkdown.panResume': params => service.resumePanTask(params.id),
    'linkdown.panCancel': params => service.cancelPanTask(params.id),
    'linkdown.panClearCompleted': () => service.clearPanCompleted(),
    'linkdown.chooseFolder': () => service.chooseFolder(),
    'linkdown.saveSettings': params => service.updateSettings(params ?? {}),
    'linkdown.setCookieBrowser': params => service.setCookieBrowser(String(params.browser ?? '')),
    'linkdown.biliLoginStart': () => service.startBiliLogin(),
    'linkdown.biliLoginStatus': () => service.biliLoginStatus(),
    'linkdown.biliLoginCancel': () => service.cancelBiliLogin(),
    'linkdown.biliStatus': () => service.biliAccountStatus(true),
    'linkdown.biliLogout': () => service.logoutBili(),
    'linkdown.startVideo': params =>
      service.startVideo({
        url: String(params.url ?? ''),
        download: params.download === true,
        optionIndex: Number.isInteger(params.optionIndex) ? params.optionIndex : null,
        needsFfmpeg: params.needsFfmpeg === true,
        listSource: String(params.listSource ?? ''),
      }),
    'linkdown.switchCollection': params => {
      const url = String(params.url ?? '');
      return service.startVideo({
        url,
        download: false,
        listSource: String(params.key ?? ''),
        myFavs: url === MY_FAVORITES_URL,
      });
    },
    'linkdown.myFavorites': () => service.startVideo({
      url: MY_FAVORITES_URL,
      download: false,
      myFavs: true,
    }),
    'linkdown.enqueueVideos': params => service.enqueueVideos(params ?? {}),
    'linkdown.retryVideo': params => service.retryVideo(params.id),
    'linkdown.pauseVideo': params => service.pauseVideo(params.id),
    'linkdown.pauseQueue': () => service.pauseQueue(),
    'linkdown.resumeQueue': () => service.resumeQueue(),
    'linkdown.openFolder': params => service.openHistoryFolder(params.id),
    'linkdown.openFile': params => service.openHistoryFile(params.id),
    'linkdown.deleteHistory': params => service.deleteHistory(params.id),
    'linkdown.deleteHistoryMany': params => service.deleteHistoryMany(params.ids),
    'linkdown.clearHistory': () => service.clearHistory(),
    'linkdown.retryDownload': params => service.retryDownload(params.id),
    'linkdown.cancel': params => service.cancel(params.id),
  },
});
