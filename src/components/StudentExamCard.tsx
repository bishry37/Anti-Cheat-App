import React from 'react';
import { Key, Scissors } from 'lucide-react';
import { Setting } from '../types';
import { StudentCardPhoto } from './StudentCardPhoto';
import brandLogo from '../assets/images/logo1.png';

interface StudentExamCardProps {
  studentName: string;
  className: string;
  pin: string;
  studentPhoto?: string;
  setting?: Setting | null;
  showKop?: boolean;
  classNameContainer?: string;
}

export const StudentExamCard: React.FC<StudentExamCardProps> = ({
  studentName,
  className,
  pin,
  studentPhoto,
  setting,
  showKop = true,
  classNameContainer = '',
}) => {
  return (
    <div
      className={`border-2 border-dashed border-slate-300 rounded-xl p-4 bg-white flex flex-col justify-between relative shadow-xs ${classNameContainer}`}
    >
      {/* Kop Kartu */}
      {showKop && (
        <div className="flex items-center gap-2.5 pb-2.5 mb-2.5 border-b-2 border-slate-900">
          <img
            src={setting?.schoolLogo || brandLogo}
            alt="Logo Sekolah"
            className="w-10 h-10 object-contain shrink-0"
            referrerPolicy="no-referrer"
          />
          <div className="min-w-0 flex-1 text-center">
            <h4 className="text-xs font-black uppercase text-slate-900 tracking-tight leading-tight">
              {setting?.schoolName || 'EXAM PRO PLUS - CBT'}
            </h4>
            <p className="text-[9px] font-bold text-slate-500 uppercase tracking-wider leading-none mt-1 truncate">
              {setting?.schoolSlogan || setting?.schoolAddress || 'KARTU LOGIN PESERTA UJIAN'}
            </p>
          </div>
        </div>
      )}

      {/* Header Kartu */}
      <div className="flex items-center justify-center bg-slate-900 text-white px-3 py-1 rounded-md mb-3">
        <span className="text-[10px] font-black tracking-widest uppercase">KARTU PESERTA UJIAN</span>
      </div>

      {/* Detail Peserta dengan Foto 2x3 */}
      <div className="flex gap-3.5 items-center flex-1">
        <StudentCardPhoto
          photo={studentPhoto}
          studentName={studentName}
          className="w-16 h-24 sm:w-20 sm:h-[106px] border-2 border-slate-300 rounded-md shadow-2xs"
        />

        <div className="space-y-2 flex-1 min-w-0">
          <div>
            <div className="text-[8px] font-bold text-slate-400 uppercase tracking-wider">NAMA SISWA</div>
            <div className="text-xs sm:text-sm font-black text-slate-900 uppercase truncate bg-slate-50 border border-slate-200 px-2.5 py-1 rounded mt-0.5">
              {studentName}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="text-[8px] font-bold text-slate-400 uppercase tracking-wider">KELAS</div>
              <div className="text-[11px] font-bold text-slate-800 uppercase bg-slate-50 border border-slate-200 px-2 py-1 rounded mt-0.5 truncate">
                {className}
              </div>
            </div>
            <div>
              <div className="text-[8px] font-bold text-amber-700 uppercase tracking-wider flex items-center gap-0.5">
                <Key className="w-2.5 h-2.5" /> PASSWORD
              </div>
              <div className="text-xs font-mono font-black text-amber-900 bg-amber-50 border border-amber-300 px-2 py-1 rounded text-center tracking-widest mt-0.5 tabular-nums">
                {pin}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Footer Kartu */}
      <div className="mt-3 pt-2 border-t border-slate-200 flex items-center justify-between text-[9px] text-slate-400 font-bold uppercase">
        <span>Portal Ujian: examproplus.vercel.app</span>
        <span className="flex items-center gap-1 text-slate-400">
          <Scissors className="w-3 h-3" /> Gunting di sini
        </span>
      </div>
    </div>
  );
};
