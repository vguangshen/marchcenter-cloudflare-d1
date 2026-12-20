import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildCiphertext,
    encodeGbk,
    buildStudentBaseClassPlaintext
} from '../../server/utils/officialCompat/ticketCodec.js';

const VERIFIED_PLAINTEXT = '{"studentID":"student-1","password":"","nickName":""}';
const VERIFIED_CIPHERTEXT = '636559C5FDDFC3B2158CE2B4503AC97150496F77BE75A87421E05597869F52958AD2905F675AA9F80A2DE86BE15A3FC2908F541B3B29E7E3';

test('StudentBaseClass uses official field order and empty-string defaults', () => {
    assert.equal(buildStudentBaseClassPlaintext({ studentID: 'student-1' }), VERIFIED_PLAINTEXT);
    assert.equal(
        buildStudentBaseClassPlaintext({ studentID: 'student-1', password: null, nickName: undefined }),
        VERIFIED_PLAINTEXT
    );
});

test('GetRegisterCode fixed ciphertext matches the original JAR byte-for-byte', () => {
    assert.equal(buildCiphertext({ studentID: 'student-1' }, 'itmc'), VERIFIED_CIPHERTEXT);
});


// Accepted by the live YX030105 .NET product (redirects to TrainStudent/TaskList.aspx);
// the UTF-8 form of the same ticket was rejected with "未查找到当前账号".
const VERIFIED_GBK_CIPHERTEXT = '636559C5FDDFC3B2A600E5ED518865D6DBAC4FE2BE359C2B68C36B44525CE4F184D2A85D4F96B149D02A0FBA0D134EB1EFA710667CC31EDCA1D7ED60B4D4CA8B5E8A948A02E3E1F452EFF04D43B3196E';

test('SOAP tickets encode Chinese account names as GBK, as the .NET products decrypt them', () => {
    assert.deepEqual([...encodeGbk('XS-电子')], [0x58, 0x53, 0x2d, 0xb5, 0xe7, 0xd7, 0xd3]);
    assert.equal(buildCiphertext({ studentID: 'XS-ces-电子商务师竞赛-b8b8cbfcc1fe' }, 'itmc'), VERIFIED_GBK_CIPHERTEXT);
    assert.throws(() => encodeGbk('😀'), /无法识别的字符/);
});
