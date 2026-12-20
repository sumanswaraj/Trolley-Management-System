import QRCode from 'qrcode';
import { fail } from '../errors.mjs';

export function labelService(repository) {
  return {
    async svg(id, kind = 'trolleys') {
      const location = kind === 'locations';
      const record = location
        ? await repository.locationExists(id)
        : await repository.trolleyExists(id);
      if (!record) fail(404, location ? 'Location not found' : 'Trolley not found');
      const code = location ? 'LOC:' + id : id;
      if (location && (await repository.scan(code, code)))
        fail(409, 'Location code conflicts with an asset or tag');
      if (!location && code.startsWith('LOC:') && (await repository.locationExists(code.slice(4))))
        fail(409, 'Asset code conflicts with a location');
      return QRCode.toString(code, {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 4,
        width: 320,
      });
    },
    async scan(code) {
      const asset = await repository.scan(code, code);
      if (code.startsWith('LOC:') && (await repository.locationExists(code.slice(4)))) {
        if (asset) fail(409, 'Ambiguous label. Check the asset and location IDs.');
        return { kind: 'location', id: code.slice(4) };
      }
      if (!asset) fail(404, 'Unknown asset, tag or location');
      return asset;
    },
  };
}
