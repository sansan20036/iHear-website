// Classroom 3.0 round 3 (2026-11-21): the words of a fixed room's page (/classroom/r/<room>), three
// languages. The prompt stays in English in every language, as the iHear teacher asked.
// Round 16 (2026-11-24, the user): a name may be Chinese (Traditional or Simplified) or English.
// Round 18l (2026-11-28, the user, with the entry page's concept image): an English name only; the
// page welcomes, names the classroom, and says when its lessons are recorded (a notice, no tick box).

export const ROOM_COPY = {
  zhHant: {
    title: "iHear 線上教室", welcome: "歡迎來到你的教室", classroom: "教室", prompt: "Your English Name", promptLocal: "請輸入你的英文名字",
    recorded: "本堂課程將自動錄影，並儲存至 iHear 指定的 Google Drive。",
    // 2026-12-05: the room's information (its name, the recording notice) did not come; no entry without it.
    infoFailed: "讀不到這間教室的資訊，所以還不能進入。請重新整理這一頁。",
    // 2026-12-03 (the user, with the teacher): one plain line on every step, no particular person to
    // call; the contact details themselves are in each class notice, so the line points there.
    help: "有問題請聯絡 iHear Team（簡訊、LINE、WeChat 等），聯絡方式詳見上課通知。",
    enter: "進入教室", entering: "送出中…",
    waiting: "已經通知老師。老師讓你進入後，這個頁面會自動帶你進教室。請不要關掉這個頁面。",
    directEntering: "正在進入教室…",
    admitted: "老師已經讓你進入，正在帶你進教室…",
    error: "暫時連不上教室，稍後會自動再試。", other: "用另一個名字重新輸入",
    noLink: "這個網址少了教室的連結。請用老師給你的完整連結再打開一次。",
    // Gate B (round 10): a student's own link (#p=), only where the site may record fixed rooms.
    passNote: "這是你自己的上課連結，請不要給別人。按下按鈕後，老師會讓你進入。", passEnter: "請老師讓我進入",
    passReplaced: "這個個人連結已經更換或停用。請向老師要新的連結。",
    passNameTaken: "教室裡同名的人太多了。請聯絡老師。",
    states: {
      declined: "老師沒有讓你進入這間教室。如果有問題，請聯絡老師。",
      removed: "你已經離開這間教室。如果有問題，請聯絡老師。",
      expired: "等了太久，這次的申請已經失效。請重新輸入名字。",
      replaced: "這個教室連結已經更換。請向老師要新的連結。",
      ended: "這次上課已經結束。",
      closed: "這間教室目前停用，這次的申請已經結束。請向老師確認。",
    } as Record<string, string>,
    reasons: {
      NOT_FOUND: "找不到這間教室。請確認你用的是老師給你的完整連結。",
      LINK_REPLACED: "這個教室連結已經更換。請向老師要新的連結。",
      INVALID_NAME: "請用英文字母輸入名字（可以有空格、. 和 '），最多 40 個字母。不能用中文、數字、括號或表情符號。",
      ROOM_FULL: "教室已經滿了。請聯絡老師。",
      TOO_MANY_WAITING: "等待的人很多，請過一會兒再試。",
      NAME_TAKEN: "同名的人太多了，請加上姓氏（或英文姓氏的第一個字母）。",
      ROOM_DISABLED: "這間教室目前停用。請向老師確認。",
    } as Record<string, string>,
  },
  en: {
    title: "iHear Classroom", welcome: "Welcome to your classroom", classroom: "Classroom", prompt: "Your English Name", promptLocal: "",
    recorded: "This lesson is recorded automatically and saved to iHear's Google Drive.",
    infoFailed: "This classroom's details could not be loaded, so you cannot join yet. Please reload this page.",
    help: "Questions or problems? Please contact the iHear Team (text message, LINE, WeChat, etc.). The contact details are in your class notice.",
    enter: "Join Classroom", entering: "Sending…",
    waiting: "Your teacher has been told. Once they let you in, this page takes you into the classroom. Please keep this page open.",
    directEntering: "Entering the classroom…",
    admitted: "Your teacher let you in; taking you to the classroom…",
    error: "The classroom cannot be reached right now; trying again shortly.", other: "Enter another name",
    noLink: "This address is missing the classroom's link. Please open the full link your teacher gave you.",
    // Gate B (round 10): a student's own link (#p=), only where the site may record fixed rooms.
    passNote: "This is your own link for class; please do not share it. Press the button and your teacher will let you in.", passEnter: "Ask to come in",
    passReplaced: "This personal link has been replaced or is no longer in use. Please ask your teacher for a new link.",
    passNameTaken: "Too many people in the classroom have this name. Please contact your teacher.",
    states: {
      declined: "Your teacher did not let you into this classroom. Please contact your teacher if you need help.",
      removed: "You have left this classroom. Please contact your teacher if you need help.",
      expired: "You waited too long and this request has lapsed. Please enter your name again.",
      replaced: "This classroom link has been replaced. Please ask your teacher for the new link.",
      ended: "This lesson has ended.",
      closed: "This classroom is not in use right now, so this request has ended. Please check with your teacher.",
    } as Record<string, string>,
    reasons: {
      NOT_FOUND: "This classroom cannot be found. Please check that you used the full link your teacher gave you.",
      LINK_REPLACED: "This classroom link has been replaced. Please ask your teacher for the new link.",
      INVALID_NAME: "Please use English letters (spaces, . and ' are fine), at most 40: no Chinese characters, digits, brackets or emoji.",
      ROOM_FULL: "The classroom is full. Please contact your teacher.",
      TOO_MANY_WAITING: "Many people are waiting; please try again in a moment.",
      NAME_TAKEN: "Too many people have this name; add the first letter of your family name.",
      ROOM_DISABLED: "This classroom is not in use right now. Please check with your teacher.",
    } as Record<string, string>,
  },
  zhHans: {
    title: "iHear 在线教室", welcome: "欢迎来到你的教室", classroom: "教室", prompt: "Your English Name", promptLocal: "请输入你的英文名字",
    recorded: "本堂课程将自动录影，并储存至 iHear 指定的 Google Drive。",
    infoFailed: "读不到这间教室的信息，所以还不能进入。请刷新这一页。",
    help: "有问题请联系 iHear Team（短信、LINE、WeChat 等），联系方式详见上课通知。",
    enter: "进入教室", entering: "发送中…",
    waiting: "已经通知老师。老师让你进入后，这个页面会自动带你进教室。请不要关掉这个页面。",
    directEntering: "正在进入教室…",
    admitted: "老师已经让你进入，正在带你进教室…",
    error: "暂时连不上教室，稍后会自动再试。", other: "用另一个名字重新输入",
    noLink: "这个网址少了教室的链接。请用老师给你的完整链接再打开一次。",
    // Gate B (round 10): a student's own link (#p=), only where the site may record fixed rooms.
    passNote: "这是你自己的上课链接，请不要给别人。按下按钮后，老师会让你进入。", passEnter: "请老师让我进入",
    passReplaced: "这个个人链接已经更换或停用。请向老师要新的链接。",
    passNameTaken: "教室里同名的人太多了。请联系老师。",
    states: {
      declined: "老师没有让你进入这间教室。如果有问题，请联系老师。",
      removed: "你已经离开这间教室。如果有问题，请联系老师。",
      expired: "等了太久，这次的申请已经失效。请重新输入名字。",
      replaced: "这个教室链接已经更换。请向老师要新的链接。",
      ended: "这次上课已经结束。",
      closed: "这间教室目前停用，这次的申请已经结束。请向老师确认。",
    } as Record<string, string>,
    reasons: {
      NOT_FOUND: "找不到这间教室。请确认你用的是老师给你的完整链接。",
      LINK_REPLACED: "这个教室链接已经更换。请向老师要新的链接。",
      INVALID_NAME: "请用英文字母输入名字（可以有空格、. 和 '），最多 40 个字母。不能用中文、数字、括号或表情符号。",
      ROOM_FULL: "教室已经满了。请联系老师。",
      TOO_MANY_WAITING: "等待的人很多，请过一会儿再试。",
      NAME_TAKEN: "同名的人太多了，请加上姓氏（或英文姓氏的第一个字母）。",
      ROOM_DISABLED: "这间教室目前停用。请向老师确认。",
    } as Record<string, string>,
  },
};
