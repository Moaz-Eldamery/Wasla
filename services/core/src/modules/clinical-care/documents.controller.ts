import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { DocumentTemplateDto, IssueDocumentDto } from './documents.dto.js';
import { DocumentsService } from './documents.service.js';

/** Templates and issued documents (KAN-57), for doctors only. */
@Controller()
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get('doctors/me/document-templates')
  @Roles('DOCTOR')
  @Header('Cache-Control', 'private, no-store')
  listTemplates(@CurrentCaller() caller: Caller) {
    return this.documents.listTemplates(caller);
  }

  @Post('doctors/me/document-templates')
  @Roles('DOCTOR')
  createTemplate(@CurrentCaller() caller: Caller, @Body() body: DocumentTemplateDto) {
    return this.documents.createTemplate(caller, body);
  }

  @Put('doctors/me/document-templates/:templateId')
  @Roles('DOCTOR')
  updateTemplate(
    @CurrentCaller() caller: Caller,
    @Param('templateId', IdPipe) templateId: string,
    @Body() body: DocumentTemplateDto,
  ) {
    return this.documents.updateTemplate(caller, templateId, body);
  }

  @Delete('doctors/me/document-templates/:templateId')
  @Roles('DOCTOR')
  @HttpCode(204)
  deleteTemplate(@CurrentCaller() caller: Caller, @Param('templateId', IdPipe) templateId: string) {
    return this.documents.deleteTemplate(caller, templateId);
  }

  @Get('appointments/:appointmentId/documents')
  @Roles('DOCTOR')
  @Header('Cache-Control', 'private, no-store')
  listDocuments(@CurrentCaller() caller: Caller, @Param('appointmentId', IdPipe) appointmentId: string) {
    return this.documents.listDocuments(caller, appointmentId);
  }

  @Post('appointments/:appointmentId/documents')
  @Roles('DOCTOR')
  @Header('Cache-Control', 'private, no-store')
  issue(
    @CurrentCaller() caller: Caller,
    @Param('appointmentId', IdPipe) appointmentId: string,
    @Body() body: IssueDocumentDto,
  ) {
    return this.documents.issue(caller, appointmentId, body);
  }
}
