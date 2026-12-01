import {
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { IsOptional, IsUUID } from 'class-validator';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { NotificationsService } from './notifications.service.js';

class InboxQuery {
  @IsOptional() @IsUUID() cursor?: string;
}
@Controller()
@Roles('PATIENT')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get('me/notifications')
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentCaller() caller: Caller, @Query() query: InboxQuery) {
    return this.notifications.list(caller, query.cursor);
  }
  @Post('notifications/:notificationId/read')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  markRead(
    @CurrentCaller() caller: Caller,
    @Param('notificationId', IdPipe) id: string,
  ) {
    return this.notifications.markRead(caller, id);
  }
}
