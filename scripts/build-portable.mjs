import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const srcDist = path.join(root, 'apps', 'studio-app', 'dist');
const outDir = path.join(root, 'release', 'RenaultStudio-Portable');

if (!fs.existsSync(srcDist)) {
  console.error('No se encontró apps/studio-app/dist. Ejecute primero: npm run build');
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

fs.cpSync(srcDist, path.join(outDir, 'dist'), { recursive: true });
fs.copyFileSync(path.join(root, 'portable', 'server.mjs'), path.join(outDir, 'server.mjs'));
fs.copyFileSync(
  path.join(root, 'portable', 'Iniciar_Renault_Studio.bat'),
  path.join(outDir, 'Iniciar_Renault_Studio.bat')
);

const readme = `Renault Studio v1.0 — Edicion Portable (Windows)
By Sierra Electromotor

Como usar en otro PC:
1. Copie esta carpeta completa (RenaultStudio-Portable) al PC de destino.
2. Ejecute doble clic en: Iniciar_Renault_Studio.bat
   - Requiere Node.js 18+ (o copie un node.exe portatil dentro de esta misma carpeta).
   - Se abrira automaticamente en modo ventana de aplicacion (Edge/Chrome) en http://127.0.0.1:4173.
3. Soporta:
   - USB Web Serial (vLinker FS / ELM327 USB)
   - OBD2 Wi-Fi TCP (192.168.0.10:35000) via puente local integrado
   - Simulador de Banco
   - Importacion de archivos .XML DDT2000 (boton ".XML", se guardan offline en el navegador)
`;
fs.writeFileSync(path.join(outDir, 'LEEME.txt'), readme, 'utf8');

console.log(`Paquete portable generado en: ${outDir}`);
