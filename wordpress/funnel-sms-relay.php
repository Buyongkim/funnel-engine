/* =========================================================
   퍼널AI 문자 중계 (funnel-engine → 이 홈페이지 → 알리고(퍼널AI 계정) → 손님)
   WPCode → PHP Snippet → 자동 삽입 / Run Everywhere → Active
   · 2026-12-09 새로 만듦. 팀(윤정) 중계 [설정 → 엔오 문자(알리고)]와 완전히 따로 움직입니다.
     창구 주소, 저장 칸(funnel_sms), 함수 이름, 설정 화면이 모두 다릅니다.
   · 알리고는 '보내는 서버 주소(IP)'를 등록해야 해서, 주소가 고정된 이 홈페이지 서버가 대신 보냅니다.
   · 퍼널AI 알리고 키·아이디·발신번호는 [설정 → 퍼널AI 문자] 화면에서 로터스가 직접 넣습니다 (코드에 적지 않음).
   · funnel-engine(Supabase sms-sender)은 '중계 비밀번호'를 알아야만 이 창구를 쓸 수 있습니다.
   ========================================================= */
if (!function_exists('funnel_sms_opt')) {
    function funnel_sms_opt() {
        $o = get_option('funnel_sms', array());
        if (!is_array($o)) $o = array();
        if (empty($o['token'])) { $o['token'] = wp_generate_password(40, false, false); update_option('funnel_sms', $o, false); }
        return wp_parse_args($o, array('key' => '', 'user_id' => '', 'sender' => '', 'test' => 0, 'token' => ''));
    }
}

/* 알리고 한 통 보내기 → [성공 여부, 메시지]. 발신번호는 언제나 설정의 퍼널AI 발신번호 하나만 */
if (!function_exists('funnel_sms_aligo')) {
    function funnel_sms_aligo($o, $to, $text, $title) {
        $body = array(
            'key' => $o['key'], 'user_id' => $o['user_id'],
            'sender' => preg_replace('/\D/', '', $o['sender']),
            'receiver' => preg_replace('/\D/', '', $to),
            'msg' => $text,
        );
        $bytes = function_exists('iconv') ? strlen((string) iconv('UTF-8', 'CP949//IGNORE', $text)) : 999;
        if ($bytes > 90) { $body['msg_type'] = 'LMS'; $body['title'] = $title; }
        else $body['msg_type'] = 'SMS';
        if (!empty($o['test'])) $body['testmode_yn'] = 'Y';
        $err = '';
        for ($try = 0; $try < 2; $try++) {                        // 통신 오류면 한 번 더 시도
            $r = wp_remote_post('https://apis.aligo.in/send/', array('timeout' => 15, 'body' => $body));
            if (is_wp_error($r)) { $err = $r->get_error_message(); continue; }
            $j = json_decode(wp_remote_retrieve_body($r), true);
            if (is_array($j) && intval($j['result_code']) > 0) return array(true, 'ok');
            return array(false, is_array($j) ? ($j['result_code'] . ' ' . $j['message']) : 'bad response');
        }
        return array(false, 'network: ' . $err);
    }
}

/* funnel-engine이 부르는 창구: POST /wp-json/funnel/v1/sms  {token, messages:[{to,text,title?}]}  또는 {token, ping:1} */
add_action('rest_api_init', function () {
    register_rest_route('funnel/v1', '/sms', array(
        'methods' => 'POST',
        'permission_callback' => '__return_true',
        'callback' => function (WP_REST_Request $req) {
            $o = funnel_sms_opt();
            $p = $req->get_json_params();
            if (!is_array($p) || !hash_equals($o['token'], (string) ($p['token'] ?? ''))) return new WP_REST_Response(array('ok' => false, 'error' => 'forbidden'), 403);
            if (!$o['key'] || !$o['user_id'] || !$o['sender']) return new WP_REST_Response(array('ok' => false, 'error' => '퍼널AI 알리고 설정(키·아이디·발신번호)이 비어 있습니다'), 500);
            if (!empty($p['ping'])) {                                   // 연결 확인만 (문자 안 보냄)
                $r = wp_remote_post('https://apis.aligo.in/remain/', array('timeout' => 15, 'body' => array('key' => $o['key'], 'user_id' => $o['user_id'])));
                $j = is_wp_error($r) ? null : json_decode(wp_remote_retrieve_body($r), true);
                return array('ok' => is_array($j) && intval($j['result_code']) > 0, 'aligo' => $j, 'test' => !empty($o['test']));
            }
            $list = array_slice((array) ($p['messages'] ?? array()), 0, 200);
            $failed = array(); $errors = array();
            foreach ($list as $m) {
                $to = (string) ($m['to'] ?? ''); $text = (string) ($m['text'] ?? '');
                if (!$to || !$text) continue;
                list($ok, $msg) = funnel_sms_aligo($o, $to, $text, (string) ($m['title'] ?? '안내'));
                if (!$ok) { $failed[] = $to; $errors[] = $msg; }
            }
            return array('ok' => true, 'sent' => count($list) - count($failed), 'failed' => $failed, 'errors' => array_values(array_unique($errors)), 'test' => !empty($o['test']));
        },
    ));
});

/* 설정 화면: [설정 → 퍼널AI 문자] */
add_action('admin_menu', function () {
    add_options_page('퍼널AI 문자', '퍼널AI 문자', 'manage_options', 'funnel-sms', function () {
        if (!current_user_can('manage_options')) return;
        $o = funnel_sms_opt(); $note = '';
        if (!empty($_POST['funnel_sms_save']) && check_admin_referer('funnel_sms')) {
            $o['user_id'] = sanitize_text_field(wp_unslash($_POST['user_id'] ?? ''));
            $o['sender']  = preg_replace('/\D/', '', (string) ($_POST['sender'] ?? ''));
            $k = trim((string) wp_unslash($_POST['key'] ?? ''));
            if ($k !== '') $o['key'] = sanitize_text_field($k);          // 비워 두면 기존 키 유지
            $o['test'] = empty($_POST['test']) ? 0 : 1;
            if (!empty($_POST['new_token'])) $o['token'] = wp_generate_password(40, false, false);
            update_option('funnel_sms', $o, false); $note = '저장했습니다.';
        }
        if (!empty($_POST['funnel_sms_ping']) && check_admin_referer('funnel_sms')) {
            $r = wp_remote_post('https://apis.aligo.in/remain/', array('timeout' => 15, 'body' => array('key' => $o['key'], 'user_id' => $o['user_id'])));
            $j = is_wp_error($r) ? null : json_decode(wp_remote_retrieve_body($r), true);
            $note = (is_array($j) && intval($j['result_code']) > 0)
                ? '✅ 퍼널AI 알리고 연결 성공 — 남은 발송 가능: 단문 ' . intval($j['SMS_CNT']) . '건 / 장문 ' . intval($j['LMS_CNT']) . '건'
                : '❌ 연결 실패: ' . esc_html(is_array($j) ? ($j['result_code'] . ' ' . $j['message']) : (is_wp_error($r) ? $r->get_error_message() : '응답 없음'));
        }
        if (!empty($_POST['funnel_sms_testsend']) && check_admin_referer('funnel_sms')) {
            $tto = preg_replace('/\D/', '', (string) ($_POST['test_to'] ?? ''));
            if (strlen($tto) < 10) {
                $note = '❌ 받을 번호를 숫자로 정확히 넣어 주세요.';
            } else {
                list($ok, $msg) = funnel_sms_aligo($o, $tto, '[퍼널AI 시험] 이 문자를 보낸 번호가 ' . $o['sender'] . ' 인지 확인해 주세요.', '퍼널AI 시험');
                $note = ($ok ? '✅ 시험 문자 보냄' : '❌ 보내기 실패: ' . esc_html($msg)) . ' — 받는 번호 ' . esc_html($tto) . ' · 보낸 번호 ' . esc_html($o['sender'])
                      . (!empty($o['test']) ? ' (테스트 모드가 켜져 있어 실제로는 가지 않습니다)' : '');
            }
        }
        $ipr = wp_remote_get('https://api.ipify.org', array('timeout' => 8));
        $ip = is_wp_error($ipr) ? '(확인 실패)' : esc_html(trim(wp_remote_retrieve_body($ipr)));
        ?>
        <div class="wrap" style="max-width:720px">
          <h1>퍼널AI 문자 (알리고 · 퍼널AI 계정)</h1>
          <p style="background:#fff3cd;padding:8px 12px">이 화면은 <b>퍼널AI(newhealth.kr)</b> 전용입니다. 윤정 문자는 [설정 → 엔오 문자(알리고)]에서 따로 관리합니다.</p>
          <?php if ($note) echo '<div class="notice notice-info"><p>' . $note . '</p></div>'; ?>
          <h2>1. 알리고에 등록된 이 서버의 주소(IP)</h2>
          <p><code style="font-size:18px"><?php echo $ip; ?></code> ← 퍼널AI 알리고 계정 [발송 서버 IP]에 이 숫자가 있어야 합니다.</p>
          <form method="post">
            <?php wp_nonce_field('funnel_sms'); ?>
            <h2>2. 퍼널AI 알리고 정보</h2>
            <table class="form-table">
              <tr><th>알리고 아이디</th><td><input name="user_id" value="<?php echo esc_attr($o['user_id']); ?>" class="regular-text"></td></tr>
              <tr><th>API Key</th><td><input name="key" type="password" autocomplete="new-password" class="regular-text" placeholder="<?php echo $o['key'] ? '저장됨 (바꿀 때만 입력)' : '알리고에서 발급받은 키'; ?>"></td></tr>
              <tr><th>발신번호</th><td><input name="sender" value="<?php echo esc_attr($o['sender']); ?>" class="regular-text" placeholder="알리고에 등록한 번호, 숫자만"></td></tr>
              <tr><th>테스트 모드</th><td><label><input type="checkbox" name="test" value="1" <?php checked(!empty($o['test'])); ?>> 켜면 알리고가 실제로 보내지 않고 성공 여부만 알려 줍니다 (요금 없음)</label></td></tr>
            </table>
            <h2>3. 중계 비밀번호 (Supabase에 넣을 값)</h2>
            <p><input readonly value="<?php echo esc_attr($o['token']); ?>" class="large-text code" onclick="this.select()"></p>
            <p>funnel-engine Supabase [Edge Functions → Secrets]의 <code>RELAY_TOKEN</code>에 이 값을 넣으세요. <label><input type="checkbox" name="new_token" value="1"> 새로 만들기 (새로 만들면 Supabase에도 다시 넣어야 합니다)</label></p>
            <h2>4. 시험 문자 보내기 (한 통)</h2>
            <p>받을 번호 <input name="test_to" class="regular-text" placeholder="숫자만" style="max-width:200px">
               <button class="button" name="funnel_sms_testsend" value="1">시험 문자 보내기</button></p>
            <p><small>알리고 요금이 한 통 듭니다.</small></p>
            <p><button class="button button-primary" name="funnel_sms_save" value="1">저장</button>
               <button class="button" name="funnel_sms_ping" value="1">알리고 연결 확인</button></p>
          </form>
        </div>
        <?php
    });
});
