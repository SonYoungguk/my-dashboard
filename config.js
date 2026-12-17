/* 대시보드 기본값 — 선생님마다 화면의 ⚙ 설정에서 바꾼 값이 먼저입니다. */
const CONFIG = {
  // 공유 서버 (공개되어도 괜찮은 값입니다. 자료는 승인받은 선생님만 볼 수 있어요)
  server: { url: "https://ahjvzrdmnfttzlfwkxsz.supabase.co", key: "sb_publishable_-HI46y90Oz_VHaOoUBvDEQ_GEMOXfGb" },
  neisOffice: "C10",                  // 부산광역시교육청
  hideEvents: ["토요휴업일"],          // 이 글자가 들어간 학교 일정은 숨김
  showMeal: true,
  showAllergy: false,
  // D-day — find 글자가 들어간 학교 일정을 찾으면 그 날짜를 씀 (못 찾으면 date)
  ddays: [{ title: "종업식·졸업식", date: "2027-01-05", findInNeis: "종업식" }],
  shortcuts: [
    { name: "업무포털", url: "https://pen.eduptl.kr/bpm_lgn_lg00_001.do" },
    { name: "PENZ", url: "https://www.penz.kr/" },
    { name: "Claude", url: "https://claude.ai" },
    { name: "Google", url: "https://www.google.com" },
    { name: "YouTube", url: "https://www.youtube.com" },
    { name: "부산 eVPN", url: "https://evpn.pen.go.kr" },
  ],
};
