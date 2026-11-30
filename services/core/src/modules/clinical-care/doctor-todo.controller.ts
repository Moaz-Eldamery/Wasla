import { Controller, Get } from '@nestjs/common';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { DoctorToDoService } from './doctor-todo.service.js';

/** The calling doctor's to-do list (KAN-43). */
@Controller()
export class DoctorToDoController {
  constructor(private readonly todo: DoctorToDoService) {}

  @Get('doctors/me/to-do')
  @Roles('DOCTOR')
  get(@CurrentCaller() caller: Caller) {
    return this.todo.get(caller);
  }
}
