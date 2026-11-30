import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post } from '@nestjs/common';
import { IdPipe, notFound } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { WriteExplanationDto } from './result-explanations.dto.js';
import { ResultExplanationsService } from './result-explanations.service.js';

const VersionPipe = new ParseIntPipe({ exceptionFactory: () => notFound() });

/** Explanations of a result, reviewed by the test's own doctor (KAN-51, KAN-44). */
@Controller('tests/:testId/explanation')
@Roles('DOCTOR')
export class ResultExplanationsController {
  constructor(private readonly explanations: ResultExplanationsService) {}

  @Get()
  get(@CurrentCaller() caller: Caller, @Param('testId', IdPipe) testId: string) {
    return this.explanations.get(caller, testId);
  }

  @Post('draft')
  @HttpCode(200)
  draft(@CurrentCaller() caller: Caller, @Param('testId', IdPipe) testId: string) {
    return this.explanations.draft(caller, testId);
  }

  @Post()
  @HttpCode(200)
  write(
    @CurrentCaller() caller: Caller,
    @Param('testId', IdPipe) testId: string,
    @Body() body: WriteExplanationDto,
  ) {
    return this.explanations.write(caller, testId, body.text);
  }

  @Post(':version/approve')
  @HttpCode(200)
  approve(
    @CurrentCaller() caller: Caller,
    @Param('testId', IdPipe) testId: string,
    @Param('version', VersionPipe) version: number,
  ) {
    return this.explanations.review(caller, testId, version, 'APPROVED');
  }

  @Post(':version/reject')
  @HttpCode(200)
  reject(
    @CurrentCaller() caller: Caller,
    @Param('testId', IdPipe) testId: string,
    @Param('version', VersionPipe) version: number,
  ) {
    return this.explanations.review(caller, testId, version, 'REJECTED');
  }
}
