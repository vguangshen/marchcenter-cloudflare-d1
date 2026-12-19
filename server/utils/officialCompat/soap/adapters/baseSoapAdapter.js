import { OfficialAdapterParameterError } from '../../errors.js';
import { buildCiphertext } from '../../ticketCodec.js';
import { OFFICIAL_SUCCESS } from '../../resultCodec.js';
import { createAxisSoapClient } from '../soapClient.js';
import {
    parseAccountExistence,
    parseAccountMutation,
    parseGroupExistence,
    parseGroupMutation
} from './resultParsers.js';

const LONG_MIN = -9223372036854775808n;
const LONG_MAX = 9223372036854775807n;
const CLASS_OPERATION = Object.freeze({
    1: 'AddTrainGroup',
    2: 'AddAppraisalGroup',
    3: 'AddMegagameGroup'
});
const MAX_RUN_YEAR_PROFILES = new Set([
    'marketing', 'commerce', 'managementAccounting', 'enterpriseManagement'
]);

function successResult(message = '成功') {
    const result = { code: OFFICIAL_SUCCESS, succ: true, message, data: true };
    return { ...result, raw: JSON.stringify(result) };
}

function normalizeClassType(value) {
    if (value === undefined || value === null) return 1;
    if (typeof value !== 'number' || !Number.isInteger(value)
        || value < -2147483648 || value > 2147483647) {
        throw new OfficialAdapterParameterError('classType 必须是 int 整数', {
            details: { field: 'classType', value }
        });
    }
    return value;
}

function normalizeInt(value, fieldName) {
    if (typeof value !== 'number' || !Number.isInteger(value)
        || value < -2147483648 || value > 2147483647) {
        throw new OfficialAdapterParameterError(`${fieldName} 必须是 int 整数`, {
            details: { field: fieldName, value }
        });
    }
    return value;
}

function normalizeBoolean(value, fieldName) {
    if (typeof value !== 'boolean') {
        throw new OfficialAdapterParameterError(`${fieldName} 必须是 boolean`, {
            details: { field: fieldName, value }
        });
    }
    return value;
}

function normalizeLong(value, fieldName) {
    let parsed;
    if (typeof value === 'bigint') parsed = value;
    else if (typeof value === 'number' && Number.isSafeInteger(value)) parsed = BigInt(value);
    else if (typeof value === 'string' && /^-?\d+$/.test(value)) parsed = BigInt(value);
    else {
        throw new OfficialAdapterParameterError(`${fieldName} 必须是 Java long 整数`, {
            details: { field: fieldName, value }
        });
    }
    if (parsed < LONG_MIN || parsed > LONG_MAX) {
        throw new OfficialAdapterParameterError(`${fieldName} 超出 Java long 范围`, {
            details: { field: fieldName, value: String(value) }
        });
    }
    return parsed.toString();
}

function normalizeTimeRange(startTime, endTime) {
    const startPresent = startTime !== undefined && startTime !== null;
    const endPresent = endTime !== undefined && endTime !== null;
    if (!startPresent || !endPresent) return { st: 0, ed: 0 };
    return {
        st: normalizeLong(startTime, 'startTime'),
        ed: normalizeLong(endTime, 'endTime')
    };
}

function userIdText(value) {
    if (value === undefined || value === null) return 'null';
    return normalizeLong(value, 'userId');
}

function normalizeStudents(value) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
        throw new OfficialAdapterParameterError('studentList 必须是字符串数组、null 或 undefined');
    }
    return value.slice();
}

function platformStudentOptions(profileName, values) {
    if (profileName === 'net' || profileName === 'crossBorderCommerce') {
        const startExam = values.startExam === undefined || values.startExam === null
            ? true
            : normalizeBoolean(values.startExam, 'startExam');
        return { startExam };
    }
    if (profileName === 'marketing') {
        return {
            maxRunYear: normalizeInt(values.maxRunYear, 'maxRunYear'),
            autoDeal: normalizeBoolean(values.autoDeal, 'autoDeal')
        };
    }
    if (profileName === 'commerce' || profileName === 'managementAccounting'
        || profileName === 'enterpriseManagement') {
        const maxRunYear = values.maxRunYear === undefined || values.maxRunYear === null
            ? 0
            : normalizeInt(values.maxRunYear, 'maxRunYear');
        const autoDeal = values.autoDeal === undefined || values.autoDeal === null
            ? false
            : normalizeBoolean(values.autoDeal, 'autoDeal');
        return { maxRunYear, autoDeal };
    }
    throw new OfficialAdapterParameterError(`不支持的 SOAP profile: ${profileName}`);
}

function addStudentParameters(profileName, values, studentList, groupID) {
    const { st, ed } = normalizeTimeRange(values.startTime, values.endTime);
    return {
        studentList,
        groupID,
        st,
        ed,
        ...platformStudentOptions(profileName, values)
    };
}

function failedContestOperation(operationName, result) {
    return { ...result, succ: false, operationName };
}

export function createBaseSoapAdapter(options) {
    const { profileName, serviceName, baseUrl } = options;
    const soapClient = options.soapClient || createAxisSoapClient({
        fetchImplementation: options.fetchImplementation,
        credentials: options.credentials,
        timeoutMs: options.timeoutMs,
        maxResponseBytes: options.maxResponseBytes
    });
    if (!soapClient || typeof soapClient.call !== 'function') {
        throw new TypeError('soapClient.call 必须是函数');
    }
    const ticketBuilder = options.ticketBuilder || buildCiphertext;
    const ticketType = options.ticketType ?? 'itmc';
    if (typeof ticketBuilder !== 'function') throw new TypeError('ticketBuilder 必须是函数');

    const call = async (operationName, parameters) => {
        try {
            return await soapClient.call({ profileName, operationName, baseUrl, parameters });
        } catch (error) {
            if (error instanceof Error) error.operationName ??= operationName;
            throw error;
        }
    };

    async function ensureGroup(values, strict = false) {
        const classType = normalizeClassType(values.classType);
        const groupResponse = await call('IsGroupExisted', {
            groupName: values.className,
            groupID: ''
        });
        const group = parseGroupExistence(groupResponse);
        // Like the ordinary entry, only `code` decides whether a call failed.
        // Real .NET platforms answer a missing class with code 10000 and
        // succ=false; existence itself is carried by `data`.
        if (strict && group.status === 'failure') {
            return { status: 'failure', result: failedContestOperation('IsGroupExisted', group.result) };
        }
        if (group.exists) return { status: 'success', groupID: group.groupID };

        const operationName = profileName === 'crossBorderCommerce'
            ? (classType === 3 ? 'AddMegagameGroup' : 'AddGroup')
            : (CLASS_OPERATION[classType] || 'AddTrainGroup');
        const creationResponse = await call(operationName, { groupName: values.className });
        const creation = parseGroupMutation(operationName, creationResponse);
        if (strict && (creation.status === 'failure' || !creation.groupID)) {
            return { status: 'failure', result: failedContestOperation(operationName, creation.result) };
        }
        return creation;
    }

    async function commonCheckTrain(values) {
        normalizeClassType(values.classType);
        if (MAX_RUN_YEAR_PROFILES.has(profileName)
            && values.maxRunYear !== undefined && values.maxRunYear !== null) {
            normalizeInt(values.maxRunYear, 'maxRunYear');
        }
        const group = await ensureGroup(values, values.prepareOnly);
        if (group.status === 'failure') return group.result;

        await options.onAccountCheck?.();
        const existenceResponse = await call('IsStuExisted', { accountList: [values.loginName] });
        const existence = parseAccountExistence('IsStuExisted', existenceResponse);
        if (existence.status === 'failure') return existence.result;
        if (existence.accounts.includes(values.loginName)) {
            return successResult('新增学生账号成功');
        }

        const studentList = [{
            studentID: values.loginName,
            password: `train_123${userIdText(values.userId)}`,
            nickName: values.userName
        }];
        const mutationResponse = await call('AddStudent', addStudentParameters(
            profileName,
            values,
            studentList,
            group.groupID
        ));
        const mutation = parseAccountMutation('AddStudent', mutationResponse);
        if (mutation.status === 'failure') return mutation.result;
        if (!mutation.accounts.includes(values.loginName)) {
            return values.prepareOnly ? failedContestOperation('AddStudent', mutation.result) : mutation.result;
        }
        return successResult();
    }

    async function commonCheckTrainWithTeacher(values, strict = false, requireNewStudentAccounts = false) {
        normalizeClassType(values.classType);
        if (MAX_RUN_YEAR_PROFILES.has(profileName)
            && values.maxRunYear !== undefined && values.maxRunYear !== null) {
            normalizeInt(values.maxRunYear, 'maxRunYear');
        }
        const requestedStudents = normalizeStudents(values.studentList);
        const readStudents = async () => parseAccountExistence('IsStuExisted', await call('IsStuExisted', { accountList: requestedStudents }));
        // Existence is platform-wide. An old account is no proof of membership in this event's group.
        let students;
        if (requireNewStudentAccounts && requestedStudents.length) {
            students = await readStudents();
            if (students.status === 'failure') return failedContestOperation('IsStuExisted', students.result);
            if (students.accounts.length) return failedContestOperation('VerifyCompetitionStudentGroup', students.result);
        }
        const group = await ensureGroup(values, strict);
        if (group.status === 'failure') return group.result;

        await options.onAccountCheck?.();
        const teacherResponse = await call('IsTeacherExisted', { accountList: [values.loginName] });
        const teacher = parseAccountExistence('IsTeacherExisted', teacherResponse);
        if (teacher.status === 'failure') {
            return strict ? failedContestOperation('IsTeacherExisted', teacher.result) : teacher.result;
        }
        if (!teacher.accounts.includes(values.loginName)) {
            const addTeacherResponse = await call('AddTeacher', {
                groupID: group.groupID,
                teacherNameList: [values.loginName]
            });
            const addTeacher = parseAccountMutation('AddTeacher', addTeacherResponse);
            if (strict && addTeacher.status === 'failure') {
                return failedContestOperation('AddTeacher', addTeacher.result);
            }
            if (addTeacher.status === 'success'
                && !addTeacher.accounts.includes(values.loginName)) {
                return strict ? failedContestOperation('AddTeacher', addTeacher.result) : addTeacher.result;
            }
        }

        if (requestedStudents.length === 0) return successResult();
        students ??= await readStudents();
        if (students.status === 'failure') {
            return strict ? failedContestOperation('IsStuExisted', students.result) : students.result;
        }
        const existing = new Set(students.accounts);
        const missingStudents = requestedStudents.filter(loginName => !existing.has(loginName));
        if (missingStudents.length === 0) return successResult();

        const studentBeans = missingStudents.map(loginName => values.prepareOnly ? {
            // Preserve the same defaults used by an individual student sync.
            studentID: loginName,
            password: `train_123${userIdText(values.userId)}`,
            nickName: values.userName
        } : {
            studentID: loginName,
            password: strict ? `Q7${crypto.randomUUID().replaceAll('-', '').slice(0, 14)}` : 'train_123',
            nickName: loginName
        });
        const addStudentResponse = await call('AddStudent', addStudentParameters(
            profileName,
            values,
            studentBeans,
            group.groupID
        ));
        const addStudent = parseAccountMutation('AddStudent', addStudentResponse);
        if (addStudent.status === 'failure') {
            return strict ? failedContestOperation('AddStudent', addStudent.result) : addStudent.result;
        }
        if (missingStudents.some(loginName => !addStudent.accounts.includes(loginName))) {
            return strict ? failedContestOperation('AddStudent', addStudent.result) : addStudent.result;
        }
        return successResult();
    }

    async function ticketAfterCheck(check, values) {
        if (values.prepareOnly) return check(values, true);
        const result = await check(values);
        if (result.code !== OFFICIAL_SUCCESS) return result;
        return ticketBuilder({
            studentID: values.loginName,
            password: '',
            nickName: ''
        }, ticketType);
    }

    async function deleteClassAccount(values) {
        const className = String(values?.className ?? '');
        if (!className) {
            throw new OfficialAdapterParameterError('className 不能为空', {
                details: { field: 'className' }
            });
        }
        const groupResponse = await call('IsGroupExisted', {
            groupName: className,
            groupID: ''
        });
        const group = parseGroupExistence(groupResponse);
        // A failed lookup (credentials, token, outage) is not "already gone":
        // hand its result back so the caller reports the platform failure.
        if (group.status === 'failure') {
            return Object.freeze({ deleted: false, groupID: null, result: group.result });
        }
        if (!group.exists) {
            // 班级已不存在视为幂等成功，不产生远端调用。
            return Object.freeze({ deleted: false, groupID: null, result: null });
        }
        const mutationResponse = await call('DelGroup', {
            groupIDList: [group.groupID]
        });
        return Object.freeze({ deleted: true, groupID: group.groupID, result: mutationResponse });
    }

    return Object.freeze({
        serviceName,
        profileName,
        evidenceLevel: 'official-static-derived',
        // Kept for profile-specific operations that are present in the
        // official WSDL but are not part of the high-level student/teacher
        // workflow. The caller still supplies a registered operation name and
        // the schema registry validates its exact parameters.
        callOperation: call,
        commonReturnTargetId: values => values.loginName,
        commonGetLoginName: values => `${values.loginName}_${values.epuId}`,
        commonCheckTrain,
        commonCheckTrainWithTeacher,
        prepareCompetitionClass: (values, { requireNewStudentAccounts } = {}) => commonCheckTrainWithTeacher(values, true, requireNewStudentAccounts),
        commonReturnStudentBaseInfo: values => ticketAfterCheck(commonCheckTrain, values),
        commonReturnTeacherBaseInfo: values => ticketAfterCheck(commonCheckTrainWithTeacher, values),
        deleteStudentAccount: values => call('MarkStuDeleted', {
            studentIDList: [values.loginName]
        }),
        deleteClassAccount
    });
}
