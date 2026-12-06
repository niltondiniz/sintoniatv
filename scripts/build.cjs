const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const destination = path.join(root, 'dist');
const web = path.join(destination, 'web');
const tv = path.join(destination, 'webos');
const urlIndex = process.argv.indexOf('--url');
const urlArgument = urlIndex >= 0 ? process.argv[urlIndex + 1] : '';
if (urlIndex >= 0 && !urlArgument) throw new Error('Informe a URL depois de --url.');
let hostedURL;
if (urlArgument) {
  hostedURL = new URL(urlArgument);
  if (!['https:', 'http:'].includes(hostedURL.protocol) || hostedURL.username || hostedURL.password) throw new Error('Use uma URL HTTP(S) sem credenciais. HTTP é destinado ao teste em rede interna.');
}
fs.mkdirSync(web, { recursive: true });
for (const name of fs.readdirSync(path.join(root, 'app'))) {
  fs.copyFileSync(path.join(root, 'app', name), path.join(web, name));
}
// Sem --url, cria um launcher de desenvolvimento que pede o endereço da rede.
{
  fs.mkdirSync(tv, { recursive: true });
  const metadata = {
    id: 'com.sintonia.tv', version: require('../package.json').version, vendor: 'Sintonia', type: 'web',
    main: 'index.html', title: 'Sintonia', icon: 'icon.png', largeIcon: 'large-icon.png',
    appDescription: 'Sua programação do YouTube na TV.', resolution: '1920x1080',
    bgColor: '#080e1a', disableBackHistoryAPI: true, requiredACG: []
  };
  fs.writeFileSync(path.join(tv, 'appinfo.json'), JSON.stringify(metadata, null, 2) + '\n');
  if (hostedURL) {
    const safeURL = JSON.stringify(hostedURL.href).replace(/</g, '\\u003c');
    fs.writeFileSync(path.join(tv, 'index.html'), '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Sintonia</title></head><body style="background:#f4f5f8;font:28px Arial;padding:5%;color:#222632">Abrindo sua programação…<script>location.replace(' + safeURL + ');</script></body></html>');
  } else {
    fs.copyFileSync(path.join(root, 'scripts/launcher.html'), path.join(tv, 'index.html'));
  }
  fs.copyFileSync(path.join(root, 'assets/icon.png'), path.join(tv, 'icon.png'));
  fs.copyFileSync(path.join(root, 'assets/large-icon.png'), path.join(tv, 'large-icon.png'));
  console.log('Interface: dist/web | Pacote webOS: dist/webos | Destino: ' + (hostedURL ? hostedURL.href : 'configurável na TV para teste em rede interna'));
}
