import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { KnowledgeEntryDto, KnowledgeReviewDto } from './admin.dto.js';
import { KnowledgeBaseService } from './knowledge-base.service.js';

/**
 * The chatbot's knowledge base: admins edit it, doctors review changes to the
 * referral entries (which department treats which conditions).
 */
@Controller()
export class KnowledgeBaseController {
  constructor(private readonly knowledge: KnowledgeBaseService) {}

  @Get('admin/knowledge-base')
  @Roles('ADMIN')
  list() {
    return this.knowledge.list();
  }

  @Get('admin/knowledge-base/:entryId')
  @Roles('ADMIN')
  get(@Param('entryId', IdPipe) entryId: string) {
    return this.knowledge.get(entryId);
  }

  @Post('admin/knowledge-base')
  @Roles('ADMIN')
  create(@CurrentCaller() caller: Caller, @Body() body: KnowledgeEntryDto) {
    return this.knowledge.create(caller, body);
  }

  @Put('admin/knowledge-base/:entryId')
  @Roles('ADMIN')
  update(
    @CurrentCaller() caller: Caller,
    @Param('entryId', IdPipe) entryId: string,
    @Body() body: KnowledgeEntryDto,
  ) {
    return this.knowledge.update(caller, entryId, body);
  }

  @Post('admin/knowledge-base/:entryId/deactivate')
  @HttpCode(200)
  @Roles('ADMIN')
  deactivate(
    @CurrentCaller() caller: Caller,
    @Param('entryId', IdPipe) entryId: string,
  ) {
    return this.knowledge.setActive(caller, entryId, false);
  }

  @Post('admin/knowledge-base/:entryId/reactivate')
  @HttpCode(200)
  @Roles('ADMIN')
  reactivate(
    @CurrentCaller() caller: Caller,
    @Param('entryId', IdPipe) entryId: string,
  ) {
    return this.knowledge.setActive(caller, entryId, true);
  }

  @Get('knowledge-base/reviews')
  @Roles('DOCTOR')
  reviews() {
    return this.knowledge.reviews();
  }

  @Post('knowledge-base/reviews/:versionId/approve')
  @HttpCode(200)
  @Roles('DOCTOR')
  approve(
    @CurrentCaller() caller: Caller,
    @Param('versionId', IdPipe) versionId: string,
    @Body() body: KnowledgeReviewDto,
  ) {
    return this.knowledge.review(caller, versionId, 'APPROVED', body.comment);
  }

  @Post('knowledge-base/reviews/:versionId/reject')
  @HttpCode(200)
  @Roles('DOCTOR')
  reject(
    @CurrentCaller() caller: Caller,
    @Param('versionId', IdPipe) versionId: string,
    @Body() body: KnowledgeReviewDto,
  ) {
    return this.knowledge.review(caller, versionId, 'REJECTED', body.comment);
  }
}
