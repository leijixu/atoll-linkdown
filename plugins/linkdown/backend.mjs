import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPlugin} from './sdk.mjs';
import {createLinkdownService} from './service.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serviceDir = path.resolve(here, '..', '..', 'service');
let service = null;

createPlugin({
  id: 'leijixu.linkdown',
  activate: async context => {
    service = createLinkdownService({
      context,
      paths: {
        linkCore: path.join(serviceDir, 'link-core.exe'),
        panEngine: path.join(serviceDir, 'pan-engine.exe'),
      },
    });
    await service.start();
  },
  deactivate: async () => {
    await service?.stop();
    service = null;
  },
  commands: {
    'linkdown.view': () => service.view(),
    'linkdown.detect': params => service.detect(String(params.text ?? '')),
    'linkdown.openShare': params => service.openShare(params.link, String(params.pwd ?? '')),
    'linkdown.addShareTasks': params => service.addShareTasks(params.sessionId, params.entries, String(params.saveDir ?? '')),
    'linkdown.tasks': () => service.listTasks(),
    'linkdown.chooseFolder': () => service.chooseFolder(),
    'linkdown.startVideo': params =>
      service.startVideo({
        url: String(params.url ?? ''),
        download: params.download === true,
        optionIndex: Number.isInteger(params.optionIndex) ? params.optionIndex : null,
      }),
    'linkdown.cancel': params => service.cancel(params.id),
  },
});
