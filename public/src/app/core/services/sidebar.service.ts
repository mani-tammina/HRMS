import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

@Injectable({
  providedIn: 'root'
})
export class SidebarService {
  // Firstly the sidebar should be open by default
  private isOpenSubject = new BehaviorSubject<boolean>(true);
  public isOpen$ = this.isOpenSubject.asObservable();

  get isOpen(): boolean {
    return this.isOpenSubject.value;
  }

  toggle(): void {
    this.isOpenSubject.next(!this.isOpenSubject.value);
  }

  setOpen(open: boolean): void {
    this.isOpenSubject.next(open);
  }
}
