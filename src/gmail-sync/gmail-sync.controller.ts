import {
  Body,
  Controller,
  HttpCode,
  Logger,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { Public } from 'src/auth/decorators/public.decorator';
import { GmailSyncService } from './gmail-sync.service';

interface PubSubMessage {
  data: string;
  messageId: string;
  publishTime: string;
}

interface PubSubPushBody {
  message: PubSubMessage;
  subscription: string;
}

interface GmailPushData {
  emailAddress: string;
  historyId: number;
}

@Controller('gmail-sync')
export class GmailSyncController {
  private readonly logger = new Logger(GmailSyncController.name);

  constructor(private readonly gmailSyncService: GmailSyncService) {}

  /**
   * Webhook receptor de Google Cloud Pub/Sub.
   * Configurar la suscripción para hacer push a:
   *   POST /gmail-sync/push?token=<GMAIL_PUBSUB_TOKEN>
   *
   * Siempre responde 200 para evitar reintentos innecesarios de Pub/Sub.
   */
  @Public()
  @Post('push')
  @HttpCode(200)
  async handlePush(
    @Query('token') token: string,
    @Body() body: PubSubPushBody,
  ): Promise<void> {
    const expected = process.env.GMAIL_PUBSUB_TOKEN;
    if (!expected || token !== expected) {
      throw new UnauthorizedException();
    }

    try {
      const decoded = Buffer.from(body.message.data, 'base64').toString('utf8');
      const { emailAddress, historyId } = JSON.parse(decoded) as GmailPushData;
      await this.gmailSyncService.processHistoryUpdate(
        emailAddress,
        String(historyId),
      );
    } catch (err) {
      this.logger.error('Error procesando push de Pub/Sub', err);
    }
  }
}
