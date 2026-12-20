import QRCode from 'qrcode';
import { fail } from '../errors.mjs';

export function labelService(repository) {
  return {
    async svg(trolleyId) {
      const trolley = await repository.trolleyExists(trolleyId);
      if (!trolley) fail(404, 'Trolley not found');
      return QRCode.toString(trolley.id, {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 4,
        width: 320,
      });
    },
  };
}
