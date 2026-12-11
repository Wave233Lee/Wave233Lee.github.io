(function(){
  /* 站内集成：脚本随页面打包，站内页面切换（swup）后会重新执行。
     若当前页面没有看板容器（例如脚本被其它页面误加载）直接退出。 */
  if(!document.getElementById('cards')) return;
  /* 撤掉上一轮挂在 document 上的监听，避免重复触发 */
  if(window.__biliCtl){ try{ window.__biliCtl.abort(); }catch(e){} }
  window.__biliCtl = (typeof AbortController!=='undefined') ? new AbortController() : null;
  var $ = function(id){ return document.getElementById(id); };
  var DATA = { rows: [] };
  var state = { q:'', tier:'all', medal:'all', live:'all', preset:'all', sort:'wt', dir:-1 };
  var rows = [];
  var COOKIE_KEY = 'bili_watch_cookie';
  var DATA_KEY = 'bili_watch_data_v1';

  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
  function fmtDur(sec){
    sec = Math.floor(sec||0);
    if(sec<=0) return '0 分钟';
    var d=Math.floor(sec/86400), h=Math.floor(sec%86400/3600), m=Math.floor(sec%3600/60);
    if(d>0) return d+' 天 '+h+' 小时';
    if(h>0) return h+' 小时 '+m+' 分';
    return m+' 分钟';
  }
  function fmtTs(ts){
    if(!ts) return '-';
    var d=new Date(ts*1000); if(isNaN(d)) return '-';
    var p=function(n){return n<10?'0'+n:''+n;};
    return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate());
  }
  function fmtTime(ms){
    var d=new Date(ms); if(isNaN(d)) return '-';
    var p=function(n){return n<10?'0'+n:''+n;};
    return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds());
  }

  // ---------- 本机缓存 ----------
  // 分析成功后把结果存进 localStorage，下次打开直接看上次的数据，不用重新拉一遍
  function saveCache(payload, ts){
    try{
      localStorage.setItem(DATA_KEY, JSON.stringify({ts: ts||Date.now(), payload: payload}));
      return true;
    }catch(e){ return false; }
  }
  function loadCache(){
    try{
      var raw = localStorage.getItem(DATA_KEY);
      if(!raw) return null;
      var o = JSON.parse(raw);
      if(!o || !o.payload || !o.payload.rows || !o.payload.rows.length) return null;
      if(!o.ts) o.ts = Date.now();
      return o;
    }catch(e){ return null; }
  }
  function clearCache(){
    try{ localStorage.removeItem(DATA_KEY); }catch(e){}
  }
  function msg(text, kind){
    var m=$('msg'); m.textContent=text; m.className='msg on'+(kind?' '+kind:'');
  }
  function clearMsg(){ $('msg').className='msg'; }
  function setProgress(on,pct,text){
    $('prog').classList.toggle('on',!!on);
    $('progFill').style.width=(pct||0)+'%';
    $('ptext').textContent=text||'';
  }

  // ---------- 在线中转 ----------
  // 页面不暴露任何端点配置项：中转地址写死在这里，用户打开即用。
  // 中转跑在自己的阿里云服务器上（出口 IP 能通过 B 站风控），只转发固定几条白名单接口。
  var RELAY = 'https://relay.wavelee.top';

  function relayPost(path, body){
    if(!RELAY) return Promise.resolve({ok:false, j:{error:'在线中转尚未上线（正在部署中），请稍后再试'}});
    return fetch(RELAY + path, {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify(body)
    }).then(function(r){
      return r.json().then(function(j){ return {ok:r.ok, j:j}; })
        .catch(function(){ return {ok:false, j:{error:'中转返回了非 JSON 内容'}}; });
    }).catch(function(e){
      return {ok:false, j:{error:String(e && e.message || e)}};
    });
  }
  function relayGet(path){
    if(!RELAY) return Promise.resolve({ok:false, j:{error:'在线中转尚未上线（正在部署中），请稍后再试'}});
    return fetch(RELAY + path).then(function(r){
      return r.json().then(function(j){ return {ok:r.ok, j:j}; })
        .catch(function(){ return {ok:false, j:{error:'中转返回了非 JSON 内容'}}; });
    }).catch(function(e){
      return {ok:false, j:{error:String(e && e.message || e)}};
    });
  }

  // 取一次 B 站接口数据（经中转转发）
  function apiCall(target, cookie){
    return relayPost('/api/proxy', {url:target, cookie:cookie}).then(function(res){
      if(res.ok && res.j && res.j.code === 0) return res.j;
      throw new Error(String((res.j && res.j.error) || ('接口返回 code=' + (res.j && res.j.code))));
    });
  }

  // 批量取数：一次请求交给中转并发扇出，浏览器不必逐条往返
  function apiBatch(urls, cookie){
    return relayPost('/api/proxy', {urls:urls, cookie:cookie}).then(function(res){
      if(res.ok && res.j && res.j.results) return res.j.results;
      throw new Error(String((res.j && res.j.error) || '批量接口返回异常'));
    });
  }

  // 简易并发池：limit 条并行消费 items
  function pool(items, limit, worker){
    var out = new Array(items.length), i = 0;
    function next(){
      var cur = i++;
      if(cur >= items.length) return Promise.resolve();
      return worker(items[cur], cur).then(function(r){ out[cur]=r; return next(); });
    }
    var ws = [];
    for(var k=0; k<Math.min(limit, items.length); k++) ws.push(next());
    return Promise.all(ws).then(function(){ return out; });
  }

  // ---------- 拉取流程 ----------
  var PAGE_PS = 24;     // 关注列表每页条数
  var PAGE_CONC = 8;    // 关注列表分页并发
  var BATCH = 50;       // 每批查询多少个 UP 的观看时长

  function fetchAll(cookie){
    var t0 = Date.now();
    setProgress(true, 5, '连接中转…');
    var MID = null, UNAME = '', FACE = '';
    return apiCall('https://api.bilibili.com/x/web-interface/nav', cookie)
      .then(function(nav){
        MID = nav.data.mid;
        UNAME = nav.data.uname || '';
        FACE = nav.data.face || '';
        setProgress(true, 12, '登录成功，正在获取关注列表…');
        var mkUrl = function(pn){
          return 'https://api.bilibili.com/x/relation/followings?order=desc&order_type=attention'
               + '&vmid='+MID+'&pn='+pn+'&ps='+PAGE_PS;
        };
        return apiCall(mkUrl(1), cookie).then(function(d){
          var total = (d.data && d.data.total) || 0;
          var first = (d.data && d.data.list) || [];
          var pages = total ? Math.ceil(total/PAGE_PS) : 1;
          var rest = [];
          for(var pn=2; pn<=pages; pn++) rest.push(mkUrl(pn));
          // 剩余分页并行拉取
          return pool(rest, PAGE_CONC, function(u){
            return apiCall(u, cookie).then(function(dd){
              return (dd.data && dd.data.list) || [];
            }).catch(function(){ return []; });
          }).then(function(lists){
            var all = first.slice();
            lists.forEach(function(l){ all = all.concat(l); });
            setProgress(true, 32, '已获取 '+all.length+' 个关注');
            return {mid:MID, uname:UNAME, face:FACE, follows:all, total:total};
          });
        });
      })
      .then(function(ctx){
        var follows = ctx.follows;
        setProgress(true, 35, '共 '+follows.length+' 个关注，开始查询观看时长…');
        function rowOf(f, r){
          var base = { mid:String(f.mid), uname:f.uname||'', face:f.face||'', sign:f.sign||'',
            official:(f.official_verify||{}).desc||'', mtime:f.mtime||0 };
          if(!r || r.error || r.code !== 0){
            base.watch_time=0; base.watch_hours=0; base.watch_days=0;
            base.medal_name=''; base.medal_level=0; base.medal_color='#7a7a8c';
            base.send_bar=0; base.is_live=0; base.ok=false;
            base.error = (r && r.error) || ('code='+(r && r.code));
            return base;
          }
          var g = r.data || {};
          var med = g.up_medal || {};
          base.watch_time = g.watch_time||0;
          base.watch_hours = Math.round(base.watch_time/3600*10)/10;
          base.watch_days = Math.round(base.watch_time/86400*100)/100;
          base.medal_name = med.medal_name||'';
          base.medal_level = med.level||0;
          base.medal_color = med.color||('#'+(typeof med.color_start==='number'
            ? ('000000'+med.color_start.toString(16)).slice(-6) : '7a7a8c'));
          base.send_bar = g.send_bar||0; base.is_live = g.is_live||0;
          base.ok = true; base.error = '';
          return base;
        }
        // 分批交给中转扇出：浏览器每批只发一次请求
        var batches = [];
        for(var i=0; i<follows.length; i+=BATCH) batches.push(follows.slice(i, i+BATCH));
        var done = 0, out = [];
        var seq = Promise.resolve();
        batches.forEach(function(b){
          seq = seq.then(function(){
            var urls = b.map(function(f){
              return 'https://api.live.bilibili.com/xlive/general-interface/v1/guard/GuardActive'
                   + '?platform=android&ruid='+f.mid;
            });
            return apiBatch(urls, cookie).then(function(results){
              for(var k=0;k<b.length;k++){ out.push(rowOf(b[k], results[k])); done++; }
              setProgress(true, 35+60*done/follows.length, '查询观看时长 '+done+'/'+follows.length);
            }).catch(function(){
              for(var k=0;k<b.length;k++){ out.push(rowOf(b[k], {error:'批量查询失败'})); done++; }
            });
          });
        });
        return seq.then(function(){
          return {mid:ctx.mid, uname:ctx.uname, face:ctx.face, rows:out, elapsed:(Date.now()-t0)/1000};
        });
      });
  }

  function summarize(list){
    var watched = list.filter(function(r){return r.watch_time>0;});
    var total = list.reduce(function(a,r){return a+r.watch_time;},0);
    var top = watched.reduce(function(m,r){return r.watch_days>m?r.watch_days:m;},0);
    var r1 = function(x){ return Math.round(x*10)/10; };
    return {
      rows:list, total:list.length, watched:watched.length,
      medal_count:list.filter(function(r){return r.medal_level>0;}).length,
      live_count:list.filter(function(r){return r.is_live===1;}).length,
      gift_people:list.filter(function(r){return r.send_bar>0;}).length,
      gift_total:list.reduce(function(a,r){return a+r.send_bar;},0),
      total_days:r1(total/86400), total_hours:Math.round(total/3600),
      top_days:r1(top),
      avg_hours:r1(total/3600/Math.max(1,watched.length))
    };
  }

  // ---------- 渲染 ----------
  function renderCards(p){
    var cards=[
      ['累计观看时长',p.total_days.toFixed(1),'天',true],
      ['累计观看小时',Math.round(p.total_hours),'h',false],
      ['有观看记录',p.watched,'人',false],
      ['最长单 UP',p.top_days.toFixed(1),'天',false],
      ['持有勋章',p.medal_count,'人',false],
      ['送出礼物',p.gift_total,'份',false],
      ['平均每人',p.avg_hours.toFixed(1),'h',false],
      ['正在直播',p.live_count,'人',false]
    ];
    $('cards').innerHTML=cards.map(function(c){
      return '<div class="card'+(c[3]?' hl':'')+'"><div class="k">'+c[0]+'</div>'+
             '<div class="v">'+c[1]+'<small>'+c[2]+'</small></div></div>';
    }).join('');
  }
  function renderStats(){
    var buckets=[
      ['all','全部时长',function(){return true;}],
      ['g30','30 天以上',function(s){return s>=30*86400;}],
      ['g7','7-30 天',function(s){return s>=7*86400&&s<30*86400;}],
      ['g1','1-7 天',function(s){return s>=86400&&s<7*86400;}],
      ['lt1','1 天以内',function(s){return s>0&&s<86400;}],
      ['none','无观看记录',function(s){return s===0;}]
    ];
    var counts=buckets.map(function(b){
      return [b[0],b[1],DATA.rows.filter(function(r){return b[2](r.watch_time);}).length];
    });
    var max=Math.max.apply(null,counts.map(function(c){return c[2];}))||1;
    $('stats').innerHTML=counts.map(function(c){
      return '<div class="bucket'+(c[0]==='all'?' on':'')+'" data-tier="'+c[0]+'" title="点击筛选这一档">'+
             '<div class="blabel">'+c[1]+'</div><div class="btrack"><div class="bfill" style="width:'+
             (c[2]/max*100).toFixed(1)+'%"></div></div><div class="bnum">'+c[2]+' 人</div></div>';
    }).join('');
    Array.prototype.forEach.call(document.querySelectorAll('.bucket'),function(b){
      b.addEventListener('click',function(){
        var key=b.dataset.tier;
        state.tier=(state.tier===key&&key!=='all')?'all':key;
        $('tier').value=state.tier;
        Array.prototype.forEach.call(document.querySelectorAll('.bucket'),function(x){
          x.classList.toggle('on',x.dataset.tier===state.tier);
        });
        apply();
      });
    });
  }
  function renderChips(){
    var chips=[
      ['all','全部',DATA.rows.length],
      ['watched','有观看记录',DATA.rows.filter(function(r){return r.watch_time>0;}).length],
      ['medal','仅有勋章',DATA.rows.filter(function(r){return r.watch_time===0&&r.medal_level>0;}).length],
      ['none','无观看记录',DATA.rows.filter(function(r){return r.watch_time===0;}).length],
      ['live','正在直播',DATA.rows.filter(function(r){return r.is_live===1;}).length],
      ['gift','送过礼物',DATA.rows.filter(function(r){return r.send_bar>0;}).length]
    ];
    $('chips').innerHTML=chips.map(function(c){
      return '<div class="chip'+(c[0]==='all'?' on':'')+'" data-preset="'+c[0]+'">'+c[1]+
             '<span class="n">'+c[2]+'</span></div>';
    }).join('');
    Array.prototype.forEach.call(document.querySelectorAll('.chip'),function(c){
      c.addEventListener('click',function(){
        Array.prototype.forEach.call(document.querySelectorAll('.chip'),function(x){x.classList.remove('on');});
        c.classList.add('on');
        state.preset=c.dataset.preset;
        if(state.preset==='watched'&&state.tier==='none'){state.tier='all';$('tier').value='all';}
        if(state.preset==='none'&&state.tier!=='none'&&state.tier!=='all'){state.tier='all';$('tier').value='all';}
        apply();
      });
    });
  }
  function renderRows(){
    var tb=$('tbody');
    tb.innerHTML=DATA.rows.map(function(r){
      var live=r.is_live===1?'<span class="dot live" title="采集时正在直播"></span>':'<span class="dot"></span>';
      var medal=r.medal_level>0
        ?'<span class="medal" style="background:'+esc(r.medal_color)+'">'+esc(r.medal_name||'勋章')+' Lv'+r.medal_level+'</span>'
        :'<span class="medal none">无勋章</span>';
      var off=r.official?esc(r.official.slice(0,18)):'';
      if(!r.ok) off='<span class="err" title="'+esc(r.error||'')+'">查询失败</span>';
      var blob=(r.uname+' '+r.mid+' '+(r.medal_name||'')+' '+(r.sign||'')+' '+(r.official||'')).toLowerCase();
      return '<tr data-uname="'+esc(r.uname)+'" data-search="'+esc(blob)+'" data-wt="'+r.watch_time+
        '" data-mlv="'+r.medal_level+'" data-live="'+(r.is_live===1?1:0)+'" data-gift="'+r.send_bar+
        '" data-mt="'+(r.mtime||0)+'" data-ok="'+(r.ok?1:0)+'" data-color="'+esc(r.medal_color)+'">'+
        '<td class="rank">0</td>'+
        '<td class="who"><a href="https://space.bilibili.com/'+r.mid+'" target="_blank" rel="noopener">'+
        '<img class="face" src="'+esc(r.face)+'" referrerpolicy="no-referrer" loading="lazy" decoding="async" onerror="this.style.visibility=\'hidden\'" />'+
        '<div class="names"><div class="uname">'+live+' <span class="nm">'+esc(r.uname)+'</span> '+medal+'</div>'+
        '<div class="sign">'+esc((r.sign||'').slice(0,64))+'</div></div></a></td>'+
        '<td class="bar"><div class="track"><div class="fill"></div></div></td>'+
        '<td class="num">'+fmtDur(r.watch_time)+'</td>'+
        '<td class="num small">'+Number(r.watch_hours).toFixed(1)+' h</td>'+
        '<td class="ctr small">'+(r.send_bar?r.send_bar:'-')+'</td>'+
        '<td class="ctr">'+fmtTs(r.mtime)+'</td>'+
        '<td class="ctr">'+off+'</td></tr>';
    }).join('');
    rows=Array.prototype.slice.call(tb.querySelectorAll('tr'));
    rows.forEach(function(tr){
      tr._wt=+tr.dataset.wt; tr._gift=+tr.dataset.gift; tr._mlv=+tr.dataset.mlv;
      tr._mt=+tr.dataset.mt; tr._live=+tr.dataset.live; tr._uname=tr.dataset.uname;
      tr._search=tr.dataset.search;
    });
  }

  // ---------- 筛选 ----------
  function matchPreset(tr,p){
    if(p==='all') return true;
    if(p==='watched') return tr._wt>0;
    if(p==='medal') return tr._wt===0&&tr._mlv>0;
    if(p==='none') return tr._wt===0;
    if(p==='live') return tr._live===1;
    if(p==='gift') return tr._gift>0;
    return true;
  }
  function matchTier(tr,t){
    if(t==='all') return true;
    var s=tr._wt;
    if(t==='g30') return s>=30*86400;
    if(t==='g7') return s>=7*86400&&s<30*86400;
    if(t==='g1') return s>=86400&&s<7*86400;
    if(t==='lt1') return s>0&&s<86400;
    if(t==='none') return s===0;
    return true;
  }
  function matchMedal(tr,m){
    if(m==='all') return true;
    if(m==='has') return tr._mlv>0;
    if(m==='none') return tr._mlv===0;
    if(m==='lv20') return tr._mlv>=20;
    return true;
  }
  function matchLive(tr,l){
    if(l==='all') return true;
    if(l==='on') return tr._live===1;
    if(l==='off') return tr._live===0;
    return true;
  }
  function cmp(a,b,key){
    if(key==='uname') return a._uname.localeCompare(b._uname,'zh-Hans-CN');
    var va=a['_'+key], vb=b['_'+key];
    return va<vb?-1:(va>vb?1:0);
  }
  function highlight(tr){
    var nm=tr.querySelector('.nm'); if(!nm) return;
    var raw=tr.dataset.uname;
    if(!state.q){nm.textContent=raw;return;}
    var idx=raw.toLowerCase().indexOf(state.q);
    if(idx<0){nm.textContent=raw;return;}
    nm.textContent=raw.slice(0,idx);
    var b=document.createElement('b');
    b.textContent=raw.slice(idx,idx+state.q.length);
    nm.appendChild(b);
    nm.appendChild(document.createTextNode(raw.slice(idx+state.q.length)));
  }
  function apply(){
    var q=state.q, visible=[];
    rows.forEach(function(tr){
      var ok=matchPreset(tr,state.preset)&&matchTier(tr,state.tier)&&
             matchMedal(tr,state.medal)&&matchLive(tr,state.live)&&
             (!q||tr._search.indexOf(q)!==-1);
      tr.style.display=ok?'':'none';
      tr.classList.toggle('hit',ok&&q.length>0);
      if(ok) visible.push(tr);
    });
    visible.sort(function(a,b){
      var c=cmp(a,b,state.sort);
      return c!==0?c*state.dir:cmp(a,b,'wt')*state.dir;
    });
    var tb=$('tbody'), frag=document.createDocumentFragment();
    visible.forEach(function(tr){highlight(tr);frag.appendChild(tr);});
    tb.appendChild(frag);
    var maxWt=0;
    visible.forEach(function(tr){if(tr._wt>maxWt)maxWt=tr._wt;});
    visible.forEach(function(tr,i){
      var rc=tr.querySelector('.rank'); if(rc) rc.textContent=i+1;
      var fill=tr.querySelector('.fill');
      if(fill){
        var pct=maxWt>0?(tr._wt/maxWt*100):0;
        fill.style.width=pct.toFixed(1)+'%';
        fill.style.background=(+tr.dataset.mlv)>0?(tr.dataset.color||'#5c5c70'):'#5c5c70';
      }
    });
    $('count').className='count'+(visible.length===0?' zero':'');
    $('count').innerHTML='显示 <b>'+visible.length+'</b> / '+rows.length+' 人';
    $('empty').style.display=visible.length===0?'block':'none';
  }

  function expiryNote(){
    // 从 SESSDATA 里读出到期时间（SESSDATA 值形如 hash,expiry,...）
    var ck = ($('ck') && $('ck').value) || '';
    if(!ck){ try{ ck = localStorage.getItem(COOKIE_KEY) || ''; }catch(e){} }
    var m = /SESSDATA=([^;]+)/.exec(ck || '');
    if(!m) return '';
    var exp = 0;
    try{ exp = parseInt(decodeURIComponent(m[1]).split(',')[1], 10) * 1000; }catch(e){ exp = 0; }
    if(!exp || isNaN(exp) || isNaN(new Date(exp))) return '';
    var days = Math.floor((exp - Date.now()) / 86400000);
    return ' · SESSDATA 到期 <b>' + fmtTs(exp/1000) + '</b>（剩 ' + days + ' 天）';
  }

  // 右上角显示当前账号：昵称 + 头像（头像取自 B 站接口，页面已设 no-referrer）
  function showUser(uname, face){
    var chip=$('userchip');
    if(!uname){ chip.style.display='none'; return; }
    $('username').textContent = uname;
    var img=$('userface');
    img.onerror=function(){ img.style.display='none'; };
    if(face){ img.src=face; img.style.display='inline-block'; }
    else { img.removeAttribute('src'); img.style.display='none'; }
    chip.style.display='inline-flex';
  }

  function showData(payload, label, ts, tsLabel){
    DATA=payload;
    renderCards(payload); renderStats(); renderChips(); renderRows(); apply();
    $('gate').style.display='none';
    $('btnRefresh').style.display='inline-flex';
    $('btnRelogin').style.display='inline-flex';
    if(payload.uname) showUser(payload.uname, payload.face);
    var ft=$('fetchTime');
    if(ts){ ft.textContent=(tsLabel||'上次抓取 ')+fmtTime(ts); ft.style.display='inline'; }
    else { ft.textContent=''; ft.style.display='none'; }
    var head = label || ('账号 UID <b>'+esc(payload.mid||'')+'</b> · 共 <b>'+payload.total+'</b> 个关注 · 数据由浏览器实时解析');
    if(payload.mid) head += expiryNote();
    $('status').innerHTML = head;
    // 数据区上移，让看板成为首屏焦点
    window.scrollTo({top:0, behavior:'smooth'});
  }

  // 重新显示登录卡片（下方看板保留）
  function showGate(){
    $('gate').style.display='';
    $('btnRefresh').style.display='none';
    $('btnRelogin').style.display='none';
    window.scrollTo({top:0, behavior:'smooth'});
  }

  // ---------- 扫码登录 ----------
  var qrTimer = null, qrKey = '', qrSid = '';
  function qrStop(){ if(qrTimer){ clearTimeout(qrTimer); qrTimer=null; } }
  function qrText(t){ var e=$('qrtxt'); if(e) e.innerHTML=t; }
  function qrDraw(url){
    if(typeof qrcode !== 'function'){ qrText('二维码渲染库未加载（qrcode.js）'); return false; }
    var q = qrcode(0,'M');
    q.addData(url);
    q.make();
    $('qrcode').innerHTML = q.createSvgTag({cellSize:4, margin:2, scalable:true});
    return true;
  }
  function startQr(){
    $('qrwrap').classList.add('on');
    qrText('正在向 B 站申请二维码…');
    qrStop();
    relayGet('/api/auth/qrcode').then(function(res){
      var j = res.j;
      if(!res.ok || !j || j.error) throw new Error((j && j.error) || '二维码接口不可用');
      if(!qrDraw(j.url)) throw new Error('二维码渲染失败');
      qrKey = j.key || '';
      qrSid = j.sid || '';
      qrText('请用 <b>B 站 App</b> 扫描左侧二维码（有效期约 3 分钟），手机端确认后会自动继续。');
      qrPoll();
    }).catch(function(e){
      qrText('获取二维码失败：'+esc(String((e && e.message) || e)));
    });
  }
  function qrPoll(){
    if(!qrKey) return;
    relayPost('/api/auth/poll', {key: qrKey, sid: qrSid, with: 'cookie'})
      .then(function(res){
        var j = res.j;
        if(!res.ok || !j || j.error){ qrText('轮询失败：'+esc(String(j && j.error || '未知错误'))); return; }
        if(j.status === 'ok'){
          qrStop();
          $('qrwrap').classList.remove('on');
          var ck = j.cookie || '';
          try{ localStorage.setItem(COOKIE_KEY, ck); }catch(e){}
          $('ck').value = ck;
          msg('扫码登录成功'+(j.uname?('（'+esc(j.uname)+'）'):'')+'，开始拉取数据…','good');
          $('btnGo').click();
          return;
        }
        if(j.status === 'expired'){
          qrStop();
          qrText('二维码已失效，点「扫码登录」重新获取。');
          return;
        }
        qrText(esc(j.message || '等待扫码…'));
        qrTimer = setTimeout(function(){ if(!document.getElementById('qrwrap')){ qrStop(); return; } qrPoll(); }, 2000);
      })
      .catch(function(e){
        qrText('轮询出错：'+esc(String((e && e.message) || e)));
        qrTimer = setTimeout(function(){ if(!document.getElementById('qrwrap')){ qrStop(); return; } qrPoll(); }, 3000);
      });
  }

  // ---------- 事件 ----------
  // 分析/刷新的公共流程：看板已在页面上时也走这里（进度条与提示都在页头，刷新时可见）
  function runAnalysis(cookie, isRefresh){
    $('btnGo').disabled=true;
    $('btnRefresh').disabled=true;
    clearMsg();
    return fetchAll(cookie).then(function(ctx){
      var p=summarize(ctx.rows);
      p.mid=ctx.mid;
      p.uname=ctx.uname||'';
      p.face=ctx.face||'';
      var ts=Date.now();
      var saved=saveCache(p, ts);
      showData(p,'账号 UID <b>'+esc(ctx.mid)+'</b> · 共 <b>'+p.total+'</b> 个关注 · <span class="ok">实时拉取成功</span> · 用时 '+ctx.elapsed.toFixed(1)+'s', ts, '抓取于 ');
      setProgress(false,100,'完成');
      msg((isRefresh?'刷新完成':'拉取完成')+'：'+p.total+' 个关注，其中 '+p.watched+' 个有观看记录，用时 '+ctx.elapsed.toFixed(1)+' 秒。'
          +(saved?' 已缓存到本机，下次打开可直接看。':' 未能写入本机缓存（存储空间不足）。'),'good');
    }).catch(function(e){
      setProgress(false,0,'');
      msg((isRefresh?'刷新失败':'拉取失败')+'：'+esc(String(e.message||e)),'bad');
    }).then(function(){
      $('btnGo').disabled=false;
      $('btnRefresh').disabled=false;
    });
  }

  $('btnGo').addEventListener('click', function(){
    var ck=$('ck').value.trim();
    if(!ck){ msg('请先粘贴 Cookie，或点「扫码登录」用 B 站 App 扫码。','bad'); return; }
    if(ck.indexOf('SESSDATA=')<0){
      msg('Cookie 里没有 SESSDATA，请确认复制完整。','warn'); return;
    }
    try{ localStorage.setItem(COOKIE_KEY, ck); }catch(e){}
    runAnalysis(ck, false);
  });

  $('btnRefresh').addEventListener('click', function(){
    var ck=$('ck').value.trim();
    if(!ck){ try{ ck = localStorage.getItem(COOKIE_KEY) || ''; }catch(e){ ck=''; } }
    if(!ck || ck.indexOf('SESSDATA=')<0){
      msg('本机没有可用的 Cookie，请先点「扫码登录」或粘贴 Cookie，再刷新。','warn');
      return;
    }
    runAnalysis(ck, true);
  });

  $('btnQr').addEventListener('click', function(){
    startQr();
  });

  $('btnDemo').addEventListener('click', function(){
    if(typeof DEMO_RAW === 'undefined'){
      msg('正在加载示例数据…','warn');
      var s=document.createElement('script');
      s.src='/bili/sample-data.js';
      s.onload=function(){
        if(typeof DEMO_RAW==='undefined'){ msg('示例数据加载失败。','bad'); return; }
        applyDemo();
      };
      s.onerror=function(){ msg('示例数据加载失败。','bad'); };
      document.head.appendChild(s);
      return;
    }
    applyDemo();
  });

  function applyDemo(){
    var list = DEMO_RAW.map(function(a){
      var wt=a[5]||0;
      return {
        mid:String(a[0]), uname:a[1]||'', face:a[11]||'',
        sign:a[2]||'', official:a[3]||'', mtime:a[4]||0,
        watch_time:wt,
        watch_hours:Math.round(wt/3600*10)/10,
        watch_days:Math.round(wt/86400*100)/100,
        medal_name:a[6]||'', medal_level:a[7]||0, medal_color:a[8]||'#7a7a8c',
        send_bar:a[9]||0, is_live:a[10]||0, ok:true, error:''
      };
    });
    var p = summarize(list);
    showData(p,'这是<b>示例数据</b>（采集于 2026-12-07，非你的账号）。导入你自己的 Cookie 即可查看实时结果。',
      Date.UTC(2026,11,7), '示例采集于 ');
    setProgress(false,100,'');
    msg('已载入示例数据（543 个关注）。','warn');
  }

  $('btnForget').addEventListener('click', function(){
    try{ localStorage.removeItem(COOKIE_KEY); }catch(e){}
    clearCache();
    $('ck').value='';
    msg('已清除本机保存的 Cookie 与数据缓存。','good');
  });

  $('btnRelogin').addEventListener('click', function(){
    showGate();
    msg('请重新粘贴 Cookie，或点「扫码登录」重新登录。','warn');
  });

  var q=$('q'), debounce=null;
  q.addEventListener('input',function(){
    state.q=q.value.trim().toLowerCase();
    $('searchWrap').classList.toggle('has',q.value.length>0);
    clearTimeout(debounce); debounce=setTimeout(apply,90);
  });
  $('clr').addEventListener('click',function(){
    q.value=''; state.q=''; $('searchWrap').classList.remove('has'); apply(); q.focus();
  });
  $('tier').addEventListener('change',function(){state.tier=this.value;apply();});
  $('medal').addEventListener('change',function(){state.medal=this.value;apply();});
  $('live').addEventListener('change',function(){state.live=this.value;apply();});
  $('sort').addEventListener('change',function(){state.sort=this.value;syncSortHead();apply();});
  $('dir').addEventListener('click',function(){
    state.dir=state.dir===-1?1:-1;
    $('dir').textContent=state.dir===-1?'↓ 降序':'↑ 升序';
    apply();
  });
  $('reset').addEventListener('click',function(){
    state={q:'',tier:'all',medal:'all',live:'all',preset:'all',sort:'wt',dir:-1};
    q.value='';$('tier').value='all';$('medal').value='all';$('live').value='all';$('sort').value='wt';
    $('dir').textContent='↓ 降序';$('searchWrap').classList.remove('has');
    Array.prototype.forEach.call(document.querySelectorAll('.chip'),function(c){
      c.classList.toggle('on',c.dataset.preset==='all');
    });
    Array.prototype.forEach.call(document.querySelectorAll('.bucket'),function(b){
      b.classList.toggle('on',b.dataset.tier==='all');
    });
    syncSortHead();apply();
  });
  function syncSortHead(){
    Array.prototype.forEach.call(document.querySelectorAll('th.sortable'),function(th){
      var on=th.dataset.sort===state.sort;
      th.classList.toggle('active',on);
      var arw=th.querySelector('.arw');
      if(arw) arw.textContent=on?(state.dir===-1?'▼':'▲'):'▼';
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll('th.sortable'),function(th){
    th.addEventListener('click',function(){
      var key=th.dataset.sort;
      if(state.sort===key){state.dir=state.dir===-1?1:-1;}
      else{state.sort=key;state.dir=(key==='uname'||key==='mt')?1:-1;}
      $('dir').textContent=state.dir===-1?'↓ 降序':'↑ 升序';
      $('sort').value=['wt','mt','gift','mlv','uname'].indexOf(state.sort)>=0?state.sort:'wt';
      syncSortHead();apply();
    });
  });
  document.addEventListener('keydown',function(e){
    if(!document.getElementById('q')) return;
    if(e.key==='/'&&document.activeElement!==q&&document.activeElement.tagName!=='SELECT'&&
       document.activeElement.tagName!=='TEXTAREA'){
      e.preventDefault();q.focus();q.select();
    } else if(e.key==='Escape'){
      if(document.activeElement===q&&q.value){
        q.value='';state.q='';$('searchWrap').classList.remove('has');apply();
      }
    }
  }, window.__biliCtl ? { signal: window.__biliCtl.signal } : false);

  // 恢复本机保存的 Cookie（仅存于本机浏览器）
  try{
    var saved=localStorage.getItem(COOKIE_KEY);
    if(saved){ $('ck').value=saved; $('status').innerHTML='已找到本机保存的 Cookie，点「开始分析」或「扫码登录」即可。'; }
  }catch(e){}

  // 恢复本机缓存的数据：直接展示上次抓取的看板，不必重新拉一遍
  var cached=loadCache();
  if(cached){
    showData(cached.payload,
      '账号 UID <b>'+esc(cached.payload.mid||'')+'</b> · 共 <b>'+cached.payload.total+'</b> 个关注 · '
      +'<span style="color:var(--amber)">本机缓存</span>',
      cached.ts);
    msg('已载入本机缓存的数据（上次抓取 '+fmtTime(cached.ts)+'）。点「刷新数据」可拉取实时结果。','warn');
  }

  syncSortHead();
})();
