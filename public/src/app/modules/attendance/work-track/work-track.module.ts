import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { IonicModule } from '@ionic/angular';
import { WorkTrackPage } from './work-track.page';
import { TimesheetPreviewComponent } from './timesheet-preview.component';
import { RouterModule, Routes } from '@angular/router';

const routes: Routes = [
  {
    path: '',
    component: WorkTrackPage
  }
];

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    IonicModule,
    TimesheetPreviewComponent,
    RouterModule.forChild(routes)
  ],
  declarations: [WorkTrackPage]
})
export class WorkTrackPageModule {}

