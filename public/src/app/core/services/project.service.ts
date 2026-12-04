import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, of, map, tap, catchError } from 'rxjs';
import { environment } from 'src/environments/environment';

export interface Project {
  id?: number;
  project_code: string;
  project_name: string;
  client_name: string;
  start_date: string;
  end_date: string;
  status: 'active' | 'on_hold' | 'completed' | 'cancelled';
  description?: string;
  project_manager_id: number;
}

export interface ProjectShift {
  id?: number;
  project_id?: number;
  shift_type: string;
  shift_name: string;
  start_time: string;
  end_time: string;
  timezone: string;
  is_active: boolean;
}

export interface ProjectAssignment {
  id?: number;
  employee_id: number;
  role_in_project: string;
  allocation_percentage: number;
  shift_id: number;
  assignment_start_date: string;
  assignment_end_date: string;
}

@Injectable({ providedIn: 'root' })
export class ProjectService {
  private readonly BASE_URL = `${environment.apiURL}/api/projects`;
  private workTrackDepartmentsSubject = new BehaviorSubject<number[] | null>(null);
  workTrackDepartments$ = this.workTrackDepartmentsSubject.asObservable();

  constructor(private http: HttpClient) { }

  getProjects(): Observable<Project[]> {
    return this.http.get<Project[]>(this.BASE_URL);
  }

  getProjectById(id: number): Observable<Project> {
    return this.http.get<Project>(`${this.BASE_URL}/${id}`);
  }

  createProject(payload: Project): Observable<any> {
    return this.http.post(this.BASE_URL, payload);
  }

  updateProject(id: number, payload: Partial<Project>): Observable<any> {
    return this.http.put(`${this.BASE_URL}/${id}`, payload);
  }

  deleteProject(id: number): Observable<any> {
    return this.http.delete(`${this.BASE_URL}/${id}`);
  }

  /* ================= SHIFTS ================= */

  getProjectShifts(projectId: number): Observable<ProjectShift[]> {
    return this.http.get<ProjectShift[]>(`${this.BASE_URL}/${projectId}/shifts`);
  }

  createProjectShift(projectId: number, payload: ProjectShift): Observable<any> {
    return this.http.post(`${this.BASE_URL}/${projectId}/shifts`, payload);
  }

  updateProjectShift(shiftId: number, payload: any): Observable<any> {
    return this.http.put(`${this.BASE_URL}/shifts/${shiftId}`, payload);
  }

  deleteProjectShift(shiftId: number): Observable<any> {
    return this.http.delete(`${this.BASE_URL}/shifts/${shiftId}`);
  }

  /* ================= ASSIGNMENTS ================= */

  getAssignments(projectId: number): Observable<any[]> {
    return this.http.get<any[]>(`${this.BASE_URL}/${projectId}/assignments`);
  }

  assignEmployee(projectId: number, payload: ProjectAssignment): Observable<any> {
    return this.http.post(`${this.BASE_URL}/${projectId}/assignments`, payload);
  }

  updateAssignment(assignmentId: number, payload: any): Observable<any> {
    return this.http.put(`${this.BASE_URL}/assignments/${assignmentId}`, payload);
  }

  deleteAssignment(assignmentId: number): Observable<any> {
    return this.http.delete(`${this.BASE_URL}/assignments/${assignmentId}`);
  }

  /* ================= WORK TRACK DEPARTMENT CONFIG ================= */

  getWorkTrackDepartments(force = false): Observable<number[]> {
    const cached = this.workTrackDepartmentsSubject.value;
    if (!force && cached !== null) {
      return of(cached);
    }
    return this.http
      .get<{ success: boolean; department_ids: number[] }>(
        `${this.BASE_URL}/config/work-track-departments`
      )
      .pipe(
        map((res) => (Array.isArray(res?.department_ids) ? res.department_ids.map(Number) : [])),
        tap((ids) => this.workTrackDepartmentsSubject.next(ids)),
        catchError(() => of([]))
      );
  }

  saveWorkTrackDepartments(departmentIds: number[]): Observable<any> {
    return this.http
      .put<{ success: boolean; department_ids: number[] }>(
        `${this.BASE_URL}/config/work-track-departments`,
        { department_ids: departmentIds }
      )
      .pipe(
        tap((res) => {
          const ids = Array.isArray(res?.department_ids)
            ? res.department_ids.map(Number)
            : departmentIds;
          this.workTrackDepartmentsSubject.next(ids);
        })
      );
  }
}
