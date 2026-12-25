// CUE 解析、編碼判斷、分軌計畫與每一軌的標籤／檔名。純函式，不碰 DOM、不碰檔案。

export class CueError extends Error {
  constructor(message, code = "cue") {
    super(message);
    this.name = "CueError";
    this.code = code;
  }
}

// CUE 的時間單位是 CD 的 frame：1/75 秒。
export const CUE_FRAMES_PER_SECOND = 75;

export function parseMsf(text) {
  const m = String(text).trim().match(/^(\d+):(\d{1,2}):(\d{1,2})$/);
  if (!m) return null;
  const sec = Number(m[2]);
  const frames = Number(m[3]);
  if (sec > 59 || frames > 74) return null;
  return (Number(m[1]) * 60 + sec) * CUE_FRAMES_PER_SECOND + frames;
}

export function framesToSamples(frames, sampleRate) {
  return Math.round((frames * sampleRate) / CUE_FRAMES_PER_SECOND);
}

function unquote(raw) {
  const s = String(raw).trim();
  if (s.startsWith('"')) {
    const end = s.lastIndexOf('"');
    return end > 0 ? s.slice(1, end) : s.slice(1);
  }
  return s;
}

export function parseCue(text) {
  const cue = {
    rem: {},
    performer: null,
    title: null,
    songwriter: null,
    catalog: null,
    files: [],
    tracks: [],
    warnings: [],
  };
  let track = null;
  const lines = String(text).replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  lines.forEach((raw, lineNo) => {
    const line = raw.trim();
    if (!line) return;
    const m = line.match(/^(\S+)\s*(.*)$/);
    const cmd = m[1].toUpperCase();
    const rest = m[2];
    switch (cmd) {
      case "REM": {
        const r = rest.match(/^(\S+)\s*(.*)$/);
        if (r) (track ? track.rem : cue.rem)[r[1].toUpperCase()] = unquote(r[2]);
        break;
      }
      case "PERFORMER":
      case "TITLE":
      case "SONGWRITER":
        (track || cue)[cmd.toLowerCase()] = unquote(rest);
        break;
      case "CATALOG":
        cue.catalog = rest.trim();
        break;
      case "FILE": {
        const f = rest.match(/^"(.*)"\s*(\S*)\s*$/) || rest.match(/^(\S+)\s*(\S*)\s*$/);
        cue.files.push({ name: f ? f[1] : rest.trim(), type: f ? f[2].toUpperCase() : "" });
        break;
      }
      case "TRACK": {
        const t = rest.match(/^(\d+)\s+(\S+)/);
        if (!t) {
          cue.warnings.push(`第 ${lineNo + 1} 行的 TRACK 看不懂：${line}`);
          break;
        }
        track = {
          number: Number(t[1]),
          type: t[2].toUpperCase(),
          title: null,
          performer: null,
          songwriter: null,
          isrc: null,
          flags: null,
          rem: {},
          indexes: {},
          indexFiles: {},
          pregap: null,
          postgap: null,
        };
        cue.tracks.push(track);
        break;
      }
      case "INDEX": {
        const i = rest.match(/^(\d+)\s+(\S+)$/);
        const frames = i ? parseMsf(i[2]) : null;
        if (!track || !i || frames === null) {
          cue.warnings.push(`第 ${lineNo + 1} 行的 INDEX 看不懂：${line}`);
          break;
        }
        track.indexes[Number(i[1])] = frames;
        track.indexFiles[Number(i[1])] = cue.files.length - 1;
        break;
      }
      case "ISRC":
        if (track) track.isrc = rest.trim();
        break;
      case "FLAGS":
        if (track) track.flags = rest.trim();
        break;
      case "PREGAP":
      case "POSTGAP":
        if (track) track[cmd.toLowerCase()] = parseMsf(rest);
        break;
      default:
        break;
    }
  });
  return cue;
}

/* ------------------------------------------------------------------ *
 * 文字編碼
 * ------------------------------------------------------------------ */

// 常用字（繁簡都收）。判斷 Big5／GBK 時，用錯的那一種解出來的多半是罕用字，
// 落在這張表裡的字數就是分數。表內含歌名與專輯常見用字。
const COMMON = new Set(Array.from(
  "的一是不了人我在有他這个们中來来上大為为和國国地到以說说時时要就出會会可也你對对生能而子那得於于著着下自之年過过發发後后作裡里" +
  "用道行所然家種种事成方多經经麼么去法學学如都同現现當当沒没動动面起看定天分還还進进好小部其些主樣样理心她本前開开但因只從从想實实日" +
  "者意無无力它與与長长把機机十民第公此已工使情明性知全三又關关點点正業业外將将兩两高間间由問问很最重並并物手應应戰战向頭头文體体政" +
  "美相見见被利什二等產产或新己制身果加西月話话合回特代內内信表化老給给世位次度門门任常先海通教兒儿原東东聲声提立及比員员解水名真論" +
  "论處处走義义各入幾几口認认條条平系氣气題题活爾尔更別别打女變变四神總总何電电數数安少報报才結结反受目太量再感建務务做接必場场件計" +
  "计管期市直德資资命山金指克許许統统區区保至隊队形社便空決决治展馬马科司五基眼書书非則则聽听白卻却界達达光放強强即像難难且權权思王" +
  "象完設设式色路記记南品住告類类求據据程北邊边死張张該该交規规萬万取拉格望覺觉術术領领共確确傳传師师觀观清今切院讓让識识候帶带導导" +
  "爭争運运笑飛飞風风步改收根乾干造言聯联持組组每濟济車车親亲極极林服快辦办議议往元英士證证近失轉转夫令準准布始怎呢存未遠远叫台單单影" +
  "具羅罗字愛爱擊击流備备兵連连調调深商算質质團团集百需價价花黨党華华城石級级整府離离況况亞亚請请技際际約约示復复病息究線线似官火斷断" +
  "精滿满支視视消越器容照須须九增研寫写稱称企八功嗎吗包片史委乎查輕轻易早曾除農农找裝装廣广顯显吧阿李標标談谈吃圖图念六引歷历首醫医局" +
  "突專专費费號号盡尽另周較较注語语僅仅考落青隨随選选列武紅红響响雖虽推勢势參参希古眾众構构房半節节土投某案黑維维革劃划敵敌致陳陈律" +
  "足態态護护七興兴派孩驗验責责營营星夠够章音跟志底站嚴严巴例防族供效續续施留講讲型料終终答緊紧黃黄絕绝奇察母京段依批群項项故按河米" +
  "圍围江織织害鬥斗雙双境客紀纪採采舉举殺杀攻父蘇苏密低朝友訴诉止細细願愿千值仍男錢钱破網网熱热助倒育屬属坐帝限船臉脸職职速刻樂乐否" +
  "剛刚威毛狀状率甚獨独球般普怕彈弹校苦創创假久錯错承印晚蘭兰試试股拿腦脑預预誰谁益陽阳若哪微尼繼继送急血驚惊傷伤素藥药適适波夜省初" +
  "喜衛卫源食險险待述陸陆習习置居勞劳財财環环排福納纳歡欢雷警獲获模充負负雲云停木遊游龍龙樹树疑層层冷洲衝冲射略範范竟句室異异激漢汉" +
  "村哈策演簡简卡罪判擔担州靜静退既衣您宗積积餘余痛檢检差富靈灵協协角佔占配徵征修皮揮挥勝胜降階阶審审沉堅坚善媽妈劉刘讀读啊超免壓压" +
  "銀银買买皇養养伊懷怀執执副亂乱抗犯追幫帮宣佛歲岁航優优怪香著田鐵铁控稅税左右份穿藝艺背陣阵草腳脚概惡恶塊块頓顿敢守酒島岛托央戶户" +
  "烈洋哥索胡款靠評评版寶宝座釋释景顧顾弟登貨货互付伯慢歐欧換换聞闻危忙核暗姐介壞坏討讨麗丽良序升監监臨临亮露永呼味野架域沙掉括艦舰" +
  "魚鱼雜杂誤误灣湾吉減减編编楚肯測测敗败屋跑夢梦散溫温困劍剑漸渐封救貴贵槍枪缺樓楼縣县尚毫移娘朋畫画班智亦耳恩短掌恐遺遗固席松祕秘" +
  "謝谢魯鲁遇康慮虑幸均銷销鐘钟詩诗藏趕赶劇剧票損损忽巨炮舊旧端探湖錄录葉叶春鄉乡附吸予禮礼港雨呀板庭婦妇歸归睛飯饭額额含順顺輸输搖" +
  "摇招婚脫脱補补謂谓督毒油療疗旅澤泽材滅灭逐莫筆笔亡鮮鲜詞词聖圣擇择尋寻廠厂睡博勒煙烟授諾诺倫伦岸奧奥唐賣卖俄炸載载洛健堂旁宮宫喝" +
  "借君禁陰阴園园謀谋宋避抓榮荣姑孫孙逃牙束跳頂顶玉鎮镇雪午練练迫爺爷篇肉嘴館馆遍凡礎础洞卷坦牛寧宁紙纸諸诸訓训私莊庄祖絲丝翻暴森塔" +
  "默握戲戏隱隐熟骨訪访弱蒙歌店鬼軟软典欲薩萨夥伙遭盤盘爸擴扩蓋盖弄雄穩稳忘億亿刺擁拥徒姆楊杨齊齐賽赛趣曲刀床迎冰虛虚玩析窗醒妻透購" +
  "购替塞努休虎揚扬途侵刑綠绿兄迅套貿贸畢毕唯谷輪轮庫库跡迹尤競竞街促延震棄弃甲偉伟麻川申緩缓潛潜閃闪售燈灯針针哲絡络抵朱埃抱鼓植純" +
  "纯夏忍頁页傑杰築筑折鄭郑貝贝尊吳吴秀混臣雅振染盛怒舞圓圆搞狂措姓殘残秋培迷誠诚寬宽宇猛擺摆梅毀毁伸摩盟末乃悲拍丁趙赵硬麥麦蔣蒋" +
  "操耶阻訂订彩抽讚赞魔紛纷沿喊違违妹浪匯汇幣币豐丰藍蓝殊獻献桌啦瓦萊莱援譯译奪夺汽燒烧距裁偏符勇觸触課课敬哭懂牆墙襲袭召罰罚俠侠廳" +
  "厅拜巧側侧韓韩冒債债曼融慣惯享戴童猶犹乘掛挂獎奖紹绍厚縱纵障訊讯涉徹彻刊丈爆烏乌役描洗瑪玛患妙鏡镜唱煩烦簽签仙彼弗症仿傾倾牌陷鳥" +
  "鸟轟轰咱菜閉闭奮奋慶庆撤淚泪茶疾緣缘播朗杜奶季丹狗尾儀仪偷奔珠蟲虫駐驻孔宜艾橋桥淡翼恨繁寒伴嘆叹旦愈潮糧粮縮缩罷罢聚徑径恰挑袋灰" +
  "捕徐珍幕映裂泰隔啟启尖忠累炎暫暂估泛荒償偿橫横拒瑞憶忆孤鼻鬧闹羊呆厲厉衡胞零窮穷舍碼码赫婆魂災灾洪腿膽胆津俗辯辩胸曉晓勁劲貧贫仁" +
  "偶輯辑邦恢賴赖圈摸仰潤润堆碰艇稍遲迟輛辆廢废淨净兇凶署壁御奉旋冬礦矿抬蛋晨伏吹雞鸡倍糊秦盾杯租騎骑乏隆診诊奴攝摄喪丧汙污渡旗甘耐" +
  "憑凭扎搶抢緒绪粗肩梁幻菲皆碎宙叔岩蕩荡綜综爬荷悉蒂返井壯壮薄悄掃扫敏礙碍殖詳详迪矛霍允幅撒剩凱凯顆颗罵骂賞赏液番箱貼贴漫酸郎腰舒" +
  "眉憂忧浮辛戀恋餐嚇吓挺勵励辭辞艘鍵键伍峰尺昨黎輩辈貫贯偵侦滑券崇擾扰憲宪繞绕趨趋慈喬乔閱阅汗枝拖墨脅胁插箭臘腊粉泥氏彭拔騙骗鳳凤慧" +
  "媒佩憤愤撲扑齡龄驅驱惜豪掩兼躍跃屍尸肅肃帕駛驶堡屆届欣惠冊册儲储飄飘桑閒闲慘惨潔洁蹤踪勃賓宾頻频仇磨遞递邪撞擬拟滾滚奏巡顏颜劑剂" +
  "績绩貢贡瘋疯坡瞧截燃焦殿偽伪柳鎖锁逼頗颇昏勸劝呈搜勤戒駕驾漂飲饮曹朵仔柔倆俩孟腐幼踐践籍牧涼凉牲佳娜濃浓芳稿竹腹跌邏逻垂遵脈脉貌" +
  "柏獄狱猜憐怜惑陶獸兽帳帐飾饰貸贷昌敘叙躺鋼钢溝沟寄扶鋪铺鄧邓壽寿懼惧詢询湯汤盜盗肥嘗尝匆輝辉奈扣廷澳嘛董遷迁凝慰厭厌臟脏騰腾幽怨" +
  "鞋丟丢埋泉湧涌轄辖躲晉晋紫艱艰魏吾慌祝郵邮吐狠鑒鉴曰械咬鄰邻赤擠挤彎弯椅陪割揭韋韦悟聰聪霧雾鋒锋梯貓猫祥闊阔譽誉籌筹叢丛牽牵鳴鸣" +
  "沈閣阁穆屈旨袖獵猎臂蛇賀贺柱拋抛鼠瑟戈牢遜逊邁迈欺噸吨琴衰瓶惱恼燕仲誘诱狼池疼盧卢仗冠粒遙遥呂吕玄塵尘馮冯撫抚淺浅敦糾纠鑽钻晶豈" +
  "岂峽峡蒼苍噴喷耗凌敲菌賠赔塗涂粹扁虧亏寂煤熊恭濕湿循暖糖賦赋抑秩帽哀宿踏爛烂袁侯抖夾夹昆肝擦豬猪煉炼恆恒慎搬紐纽紋纹玻漁渔磁銅铜" +
  "齒齿跨押怖漠疲叛遣茲兹祭醉拳彌弥斜檔档稀捷膚肤疫腫肿豆削崗岗晃吞宏癌肚隸隶履漲涨耀扭壇坛撥拨沃繪绘伐堪僕仆郭犧牺殲歼墓僱雇廉契拼" +
  "懲惩捉覆刷劫嫌瓜歇雕悶闷乳串娃繳缴喚唤贏赢蓮莲霸桃妥瘦搭赴嶽岳嘉艙舱俊址龐庞耕銳锐縫缝悔邀玲惟斥宅添挖呵訟讼氧浩羽斤酷掠妖禍祸侍" +
  "乙妨貪贪掙挣汪尿莉懸悬唇翰倉仓軌轨枚鹽盐覽览傅帥帅廟庙芬屏寺胖璃愚滴疏蕭萧姿顫颤醜丑劣柯寸扔盯辱匹俱辨餓饿蜂哦腔鬱郁潰溃謹谨糟葛" +
  "苗腸肠忌溜鴻鸿爵鵬鹏鷹鹰籠笼丘桂滋聊擋挡綱纲肌茨殼壳痕碗穴膀卓賢贤臥卧膜毅錦锦欠哩函茫昂薛皺皱誇夸豫胃舌剝剥傲拾窩窝睜睁攜携陵哼" +
  "棉晴鈴铃填飼饲渴吻扮逆脆喘罩卜爐炉柴愉繩绳胎蓄眠竭餵喂傻慕渾浑奸扇櫃柜悅悦攔拦誕诞飽饱乾泡賊贼亭夕爹酬儒姻卵氛洩泄桿杆挨僧蜜吟猩" +
  "遂狹狭肖甜霞駁驳裕頑顽摘矮秒卿畜咽披輔辅勾盆疆賭赌塑畏吵囊嗯泊肺驟骤纏缠岡冈羞瞪吊賈贾漏斑濤涛悠鹿俘錫锡卑葬銘铭灘滩嫁催璇翅盒蠻" +
  "蛮矣潘歧賜赐鮑鲍鍋锅廊拆灌勉盲宰佐啥脹胀扯禧遼辽抹筒棋褲裤唉樸朴咐孕誓喉妄拘鏈链馳驰欄栏逝竊窃豔艳臭纖纤玲棵趁匠盈翁愁瞬嬰婴孝頸" +
  "颈倘浙諒谅蔽暢畅贈赠妮莎尉凍冻跪闖闯葡厨鴨鸭顛颠遮誼谊圳吁侖仑闢辟瘤嫂陀框譚谭亨欽钦庸歉芝吼甫衫攤摊宴囑嘱衷嬌娇陝陕矩浦訝讶聳耸" +
  "裸碧摧薪淋恥耻膠胶屠鵝鹅飢饥盼脖虹翠崩賬账萍逢賺赚撐撑翔倡綿绵猴枯巫昭怔淵渊湊凑溪蠢禪禅闡阐旺寓藤匪傘伞碑挪瓊琼脂謊谎慨菩萄獅狮" +
  "掘抄嶺岭暈晕逮砍挫你妳們们戀恋淚泪寞孤獨独醒睡吻擁拥夢梦曲歌詞词唱輯辑專专集選选錄录演奏版週周馥甄渺曉晓遇見见幸福運运魔鬼天使" +
  "寂寞小手牽牵永遠远懂愛爱情人雨季節节晴光陪伴回憶忆珍惜溫温柔再見见謝谢謊谎言夜晚星空月亮海洋玫瑰煙烟火"
));

export const CUE_ENCODINGS = ["utf-8", "big5", "gbk", "shift_jis", "windows-1252", "utf-16le", "utf-16be"];

function scoreText(text) {
  let common = 0, bad = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === 0xfffd) bad += 1;
    else if (COMMON.has(ch)) common += 1;
    else if ((cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xff61 && cp <= 0xff9f)) bad += 0.5;
  }
  return common - bad * 10;
}

// 西歐字母（Björk、Beyoncé）：每個高位元組都單獨出現、夾在英文字母旁邊。中日文是成對的。
function looksWestern(bytes) {
  const letter = (b) => (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);
  let seen = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] < 0x80) continue;
    if (bytes[i] < 0xc0 && bytes[i] !== 0x92) return false;
    if (bytes[i - 1] >= 0x80 || bytes[i + 1] >= 0x80) return false;
    if (!letter(bytes[i - 1]) && !letter(bytes[i + 1])) return false;
    seen += 1;
  }
  return seen > 0;
}

export function detectCueEncoding(bytes) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  // 沒有 BOM 的 UTF-16：ASCII 指令字元之間夾著 0。
  let zerosOdd = 0, zerosEven = 0;
  const probe = Math.min(bytes.length, 400);
  for (let i = 0; i < probe; i++) if (bytes[i] === 0) (i % 2 ? zerosOdd++ : zerosEven++);
  if (zerosOdd > probe / 4) return "utf-16le";
  if (zerosEven > probe / 4) return "utf-16be";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "utf-8";
  } catch {
    // 不是合法的 UTF-8，往下比對東亞的舊編碼
  }
  let best = "big5", bestScore = -Infinity;
  if (looksWestern(bytes)) return "windows-1252";
  for (const enc of ["big5", "gbk", "shift_jis"]) {
    const text = new TextDecoder(enc).decode(bytes);
    // 日文歌名以假名為主，常用漢字表量不到；全形假名只替 Shift_JIS 加分——中文檔用它解
    // 出來的是半形假名，本來就扣分
    const kana = enc === "shift_jis" ? (text.match(/[\u3041-\u3096\u30a1-\u30fa\u30fc]/g) || []).length : 0;
    const s = scoreText(text) + kana;
    if (s > bestScore) { bestScore = s; best = enc; }
  }
  return best;
}

export function decodeCueBytes(bytes, encoding = "auto") {
  const enc = encoding === "auto" ? detectCueEncoding(bytes) : encoding;
  const text = new TextDecoder(enc).decode(bytes).replace(/^\uFEFF/, "");
  return { text, encoding: enc };
}

export function looksLikeCue(text) {
  return /^\s*TRACK\s+\d+\s+\S+/im.test(text) && /^\s*INDEX\s+\d+\s+\d+:\d+:\d+/im.test(text);
}

/* ------------------------------------------------------------------ *
 * 分軌計畫
 * ------------------------------------------------------------------ */

// 把 CUE 文字轉成「每一軌從第幾個樣本開始」的清單。
export function trackListFromCue(cue, sampleRate) {
  const audio = cue.tracks.filter((t) => t.type === "AUDIO");
  if (!audio.length) throw new CueError("CUE 裡沒有任何音訊軌（TRACK nn AUDIO）", "no-tracks");
  const filesUsed = new Set(audio.map((t) => t.indexFiles[1] ?? t.indexFiles[0]));
  if (filesUsed.size > 1) {
    throw new CueError("這份 CUE 對應好幾個音檔（每軌一個檔），本來就已經分好軌，不需要再分割", "multi-file");
  }
  return audio.map((t) => {
    const idx = t.indexes[1] ?? null;
    if (idx === null) throw new CueError(`第 ${t.number} 軌沒有 INDEX 01`, "no-index");
    return {
      number: t.number,
      title: t.title,
      performer: t.performer,
      songwriter: t.songwriter,
      isrc: t.isrc,
      start: framesToSamples(idx, sampleRate),
      rem: t.rem,
    };
  });
}

// FLAC 內嵌的 CUESHEET 區塊：位移已經是樣本數。
export function trackListFromCueSheetBlock(block) {
  const list = [];
  for (const t of block.tracks) {
    if (t.number === 170 || t.number === 255 || !t.isAudio) continue;
    const i1 = t.indexes.find((i) => i.number === 1) || t.indexes[0];
    if (!i1) continue;
    list.push({
      number: t.number,
      title: null,
      performer: null,
      songwriter: null,
      isrc: t.isrc || null,
      start: t.offset + i1.offset,
      rem: {},
    });
  }
  if (!list.length) throw new CueError("內嵌的 CUESHEET 區塊裡沒有音訊軌", "no-tracks");
  return list;
}

// 切點規則（和 foobar2000、EAC 的預設一致）：
// - 每一軌從自己的 INDEX 01 開始，到下一軌的 INDEX 01 為止。
//   兩軌之間的間隙（下一軌的 INDEX 00 到 INDEX 01）因此歸在前一軌的結尾。
// - 第一軌 INDEX 01 之前若還有音訊（隱藏的前導段），併進第一軌，不丟掉任何樣本。
// 結果：所有輸出首尾相接，剛好等於原始音檔的每一個樣本。
export function planTracks(list, totalSamples) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (i > 0 && t.start <= list[i - 1].start) {
      throw new CueError(`第 ${t.number} 軌的開始時間沒有晚於前一軌，CUE 的時間順序不對`, "order");
    }
    if (totalSamples > 0 && t.start >= totalSamples) {
      throw new CueError(`第 ${t.number} 軌的開始時間超過音檔長度——這份 CUE 可能不是這個音檔的`, "beyond");
    }
  }
  for (let i = 0; i < list.length; i++) {
    const start = i === 0 ? 0 : list[i].start;
    const end = i + 1 < list.length ? list[i + 1].start : totalSamples > 0 ? totalSamples : null;
    out.push({ ...list[i], start, end });
  }
  return { tracks: out, leadInSamples: list[0].start };
}

/* ------------------------------------------------------------------ *
 * 標籤與檔名
 * ------------------------------------------------------------------ */

// 這些只對整張有意義（或已經不成立），不帶到單曲上。
const DROP_KEYS = /^(CUESHEET|CUE_TRACK.*|TITLE|TRACKNUMBER|TRACKTOTAL|TOTALTRACKS|REPLAYGAIN_.*|ISRC|LOG|EAC LOG|LYRICS|UNSYNCEDLYRICS)$/;

export function buildTrackComments({ album = {}, track, trackTotal, sourceComments = [] }) {
  const map = new Map();
  for (const [k, v] of sourceComments) {
    const key = String(k).toUpperCase();
    if (DROP_KEYS.test(key)) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(v);
  }
  const set = (key, value) => {
    if (value === null || value === undefined) return;
    const v = String(value).trim();
    if (v) map.set(key, [v]);
  };
  const rem = album.rem || {};
  // 有些 CUE 把 REM 寫在每一首底下（實例：pt80 的整軌），那一首自己的值優先。
  const trem = track.rem || {};
  set("ALBUM", album.title);
  set("ALBUMARTIST", album.performer);
  set("ARTIST", track.performer || album.performer);
  set("TITLE", track.title || `Track ${String(track.number).padStart(2, "0")}`);
  set("TRACKNUMBER", track.number);
  set("TRACKTOTAL", trackTotal);
  set("DATE", trem.DATE || rem.DATE);
  set("GENRE", trem.GENRE || rem.GENRE);
  set("DISCNUMBER", rem.DISCNUMBER);
  set("DISCTOTAL", rem.TOTALDISCS);
  set("COMMENT", trem.COMMENT || rem.COMMENT);
  set("COMPOSER", trem.COMPOSER || track.songwriter || rem.COMPOSER || album.songwriter);
  set("ISRC", track.isrc);
  const out = [];
  for (const [k, vals] of map) for (const v of vals) out.push([k, v]);
  return out;
}

export function commentValue(comments, key) {
  const hit = comments.find(([k]) => k === key);
  return hit ? hit[1] : "";
}

export const NAME_PATTERNS = {
  "num-title": "{nn} - {title}",
  "num-dot-title": "{nn}. {title}",
  "num-artist-title": "{nn} - {artist} - {title}",
};

// Windows 不收的字元換成全形的同形字（中文標題換起來不突兀），而不是整個丟掉。
const FULLWIDTH = { "\\": "＼", "/": "／", ":": "：", "*": "＊", "?": "？", '"': "＂", "<": "＜", ">": "＞", "|": "｜" };
const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export function sanitizeFileName(name, maxLength = 120) {
  let s = String(name)
    .replace(/[\\/:*?"<>|]/g, (c) => FULLWIDTH[c])
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  const chars = Array.from(s);
  if (chars.length > maxLength) s = chars.slice(0, maxLength).join("").trim().replace(/[. ]+$/, "");
  if (!s) s = "track";
  if (RESERVED.test(s)) s = `_${s}`;
  return s;
}

export function trackFileName(patternKey, { number, title, artist }, trackTotal, ext = ".flac") {
  const pattern = NAME_PATTERNS[patternKey] || NAME_PATTERNS["num-title"];
  const nn = String(number).padStart(Math.max(2, String(trackTotal).length), "0");
  const name = pattern
    // 一次換完、用函式回傳：曲名裡的 $& 或 {artist} 才不會被當成樣式
    .replace(/\{(nn|title|artist)\}/g, (_, key) => (
      { nn, title: title || `Track ${nn}`, artist: artist || "Unknown" }[key]
    ));
  return sanitizeFileName(name) + ext;
}

// 同名時補「 (2)」「 (3)」，比對不分大小寫（Windows 的檔案系統不分）。
export function uniqueNames(names) {
  const used = new Set();
  return names.map((n) => {
    const dot = n.lastIndexOf(".");
    const base = dot > 0 ? n.slice(0, dot) : n;
    const ext = dot > 0 ? n.slice(dot) : "";
    let candidate = n;
    let i = 1;
    while (used.has(candidate.toLowerCase())) {
      i++;
      candidate = `${base} (${i})${ext}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}
