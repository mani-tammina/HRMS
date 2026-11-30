import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IonicModule } from '@ionic/angular';
import { RouterModule, Routes } from '@angular/router';
import { OverridePtEsiTdsLwfPage } from './override-pt-esi-tds-lwf.page';

const routes: Routes = [
  {
    path: '',
    component: OverridePtEsiTdsLwfPage
  }
];

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    RouterModule.forChild(routes)
  ],
  declarations: [
    OverridePtEsiTdsLwfPage
  ]
})
export class OverridePtEsiTdsLwfPageModule {}
